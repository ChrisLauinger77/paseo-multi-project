import { expect, test, vi } from "vitest";
import { fixture, TASK_LABEL, PLUGIN_LABEL, PASEO_VERSION, deferred } from "./fixture";
import {
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  attachmentSchema,
  INPUT_LABEL,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_TASK_ATTACHMENT_BYTES,
  RUN_METADATA,
  CANCELLED_METADATA,
  LAUNCH_METADATA,
  coordinatorWorkspaceSchema,
  type CoordinatorRequest,
  validateLaunchRpc,
  prepareRpc,
  type TaskLaunch,
  type TaskLaunchResult,
} from "../shared/contracts";
import { readFileSync } from "node:fs";
import { AttachmentStore } from "../server/attachments";
import { access, writeFile, readFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { archiveTask } from "../client/archive";
import {
  createCoordinator,
  coordinatorLaunches,
  verifyCoordinatorDirectory,
} from "../server/tasks";
import { launchTask, listTasks } from "../client/tasks";
import { createTaskForm } from "../client/form";
import { sortProjects } from "../shared/projects";
import type { CreationSnapshot } from "@getpaseo/protocol/messages";

test("cleans up the empty No project workspace on definite startup failure and retries unchanged input with a fresh identity", async () => {
  const f = await fixture();
  try {
    f.sessionFailures.remaining = 1;
    const form = createTaskForm();
    form.setTask("FAIL_COORDINATOR_START");
    for (const project of f.request.projects) form.toggleProject(project);
    form.setConfig(f.request.config);
    const requests: TaskLaunch[] = [];
    const replies: TaskLaunchResult[] = [];
    let delayed!: CoordinatorRequest;
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: async (input: TaskLaunch) => {
        requests.push(input);
        const reply = await launchTask(input, f.paseo, {
          ...f,
          create: (request) => {
            delayed = request;
            return f.create(request);
          },
        });
        replies.push(reply);
        return reply;
      },
    };
    expect(await form.submit(client)).toBeNull();
    expect(form.getState().error).toContain("Test provider rejected coordinator startup");
    const failed = replies[0]!;
    expect(failed).toMatchObject({ retryWithNewIdentity: true });
    expect(await f.paseo.workspaces.ref(failed.workspaceId!).refresh()).toBeNull();
    await expect(access(delayed.workspace.workspaceDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    // The host can still update metadata on an archived directory.
    const attempts = f.launches.length;
    expect(await f.create(delayed)).toMatchObject({
      cancelled: true,
      workspaceId: failed.workspaceId,
    });
    expect(f.launches).toHaveLength(attempts);
    expect(
      (
        await f.paseo.agents.list({
          filter: { includeArchived: true, includeInternal: true },
          includeBackground: true,
        })
      ).entries,
    ).toEqual([]);
    await access(path.join(f.request.projects[0]!.projectRootPath, ".git"));
    const retried = await form.submit(client);
    expect(retried).not.toBeNull();
    expect(requests[1]!.id).not.toBe(requests[0]!.id);
    expect(retried!.workspaceId).not.toBe(failed.workspaceId);
    expect(await f.paseo.workspaces.ref(retried!.workspaceId).refresh()).not.toBeNull();
    expect((await f.tools(retried!.agentId)).names()).toContain(DISCOVERY_TOOL);
  } finally {
    await f.close();
  }
}, 60000);

test.each(["completed", "missing", "outcome unknown"])(
  "keeps context and the creation identity after an ambiguous coordinator response, progress=%s",
  async (progress) => {
    const f = await fixture();
    try {
      let workspaceId: string | undefined;
      const interrupted = {
        ...f.paseo,
        workspaces: {
          ...f.paseo.workspaces,
          ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
            const workspace = f.paseo.workspaces.ref(input);
            workspaceId = workspace.id;
            return {
              ...workspace,
              agents: {
                async create(input: Parameters<typeof workspace.agents.create>[0]) {
                  let creation: CreationSnapshot | undefined;
                  await workspace.agents.create({
                    ...input,
                    onEvent: (snapshot) => {
                      creation = snapshot;
                      if (progress === "completed") input.onEvent?.(snapshot);
                    },
                  });
                  // Fault injection at the public SDK boundary, without altering daemon state.
                  if (progress === "outcome unknown")
                    input.onEvent?.({
                      ...creation!,
                      phase: "failed",
                      failedStage: "agent",
                      outcomeUnknown: true,
                      agent: undefined,
                      error: "Outcome unknown",
                    });
                  throw new Error("Response lost after coordinator creation");
                },
              },
            };
          },
        },
      };
      await expect(
        launchTask(f.request, f.paseo, {
          ...f,
          create: (request) =>
            createCoordinator(request, interrupted, new AttachmentStore(f.attachmentDirectory)),
        }),
      ).rejects.toThrow("Response lost");
      expect(await f.paseo.workspaces.ref(workspaceId!).refresh()).not.toBeNull();
      // Disabled tools would make validation reject, but creation already succeeded.
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
      await expect(f.validate(f.request)).rejects.toThrow("Enable Paseo tools");
      const retried = await f.launch();
      expect(retried.agentId).toBe(f.request.id);
      expect(retried.workspaceId).toBe(workspaceId);
      await expect(
        launchTask({ ...f.request, task: "Different input" }, f.paseo, f),
      ).rejects.toThrow("This launch identity is already in use");
      expect((await f.paseo.agents.list()).entries.map((entry) => entry.agent.id)).toEqual([
        retried.agentId,
      ]);
    } finally {
      await f.close();
    }
  },
  60000,
);

test.each([true, false])(
  "retains an uncertain submission until an unchanged retry succeeds, failureEvent=%s",
  async (failureEvent) => {
    const f = await fixture();
    try {
      let request!: CoordinatorRequest;
      const interrupted = {
        ...f.paseo,
        workspaces: {
          ...f.paseo.workspaces,
          ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
            const handle = f.paseo.workspaces.ref(input);
            return {
              ...handle,
              agents: {
                async create(options: Parameters<typeof handle.agents.create>[0]) {
                  if (failureEvent)
                    options.onEvent?.({
                      kind: "agent",
                      idempotencyKey: options.idempotencyKey!,
                      revision: 1,
                      phase: "failed",
                      failedStage: "agent",
                      outcomeUnknown: true,
                      agentId: f.request.id,
                      workspaceId: handle.id,
                      error: "Outcome unknown",
                    });
                  throw new Error("Outcome unknown");
                },
              },
            };
          },
        },
      };
      await expect(
        launchTask(f.request, f.paseo, {
          ...f,
          create: (input) => {
            request = input;
            return createCoordinator(
              input,
              interrupted,
              new AttachmentStore(f.attachmentDirectory),
            );
          },
        }),
      ).rejects.toThrow("Outcome unknown");
      const workspace = f.paseo.workspaces.ref(request.workspace.id);
      const metadata = (await workspace.refresh())!.metadata!;
      const entries = Object.entries(metadata).filter(([key]) =>
        key.startsWith("multi-project.submission."),
      );
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
      expect(entries).toEqual([]);
      const retry = launchTask(f.request, f.paseo, f);
      // An unknown outcome cannot rule out delivery during unload.
      await expect(retry).rejects.toThrow(/Enable Paseo tools.*workspace was kept/);
      expect((await workspace.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
      await access(request.workspace.workspaceDirectory);
      expect((await f.paseo.agents.list()).entries).toEqual([]);
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
      expect(await f.launch()).toEqual({ agentId: f.request.id, workspaceId: workspace.id });
    } finally {
      await f.close();
    }
  },
  60000,
);

test("preserves the provider failure when writing cancellation fails and reconciles on retry", async () => {
  const f = await fixture();
  try {
    f.sessionFailures.remaining = 1;
    const input = { ...f.request, task: "FAIL_COORDINATOR_START" };
    let workspaceId!: string;
    const failing = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const handle = f.paseo.workspaces.ref(input);
          return {
            ...handle,
            async setMetadata(patch: Parameters<typeof handle.setMetadata>[0]) {
              if (patch[CANCELLED_METADATA]) throw new Error("Metadata write failed");
              await handle.setMetadata(patch);
            },
          };
        },
      },
    };
    const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
    await expect(
      launchTask(input, f.paseo, {
        ...f,
        cancel: (request) => launches.cancel(request, failing),
        create: (request) => {
          workspaceId = request.workspace.id;
          return launches.create(request, failing);
        },
      }),
    ).rejects.toThrow("Test provider rejected coordinator startup");
    const ws = f.paseo.workspaces.ref(workspaceId);
    expect(await ws.refresh()).not.toBeNull();
    await f.driver.reloadPlugin("paseo-multi-project");
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
    expect(await launchTask(input, f.paseo, f)).toMatchObject({
      workspaceId,
      retryWithNewIdentity: true,
    });
    expect(await ws.refresh()).toBeNull();
  } finally {
    await f.close();
  }
}, 60000);

test("the creation hook blocks a request cancelled after server validation", async () => {
  const f = await fixture();
  try {
    const late = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const ws = f.paseo.workspaces.ref(input);
          return {
            ...ws,
            agents: {
              async create(options: Parameters<typeof ws.agents.create>[0]) {
                await ws.setMetadata({ [CANCELLED_METADATA]: true });
                return ws.agents.create(options);
              },
            },
          };
        },
      },
    };
    const result = await launchTask(f.request, f.paseo, {
      ...f,
      create: (request) =>
        createCoordinator(request, late, new AttachmentStore(f.attachmentDirectory)),
    });
    expect(result).toMatchObject({
      retryWithNewIdentity: true,
      error: expect.stringContaining("launch was cancelled"),
    });
    expect(f.launches.some(({ context }) => context?.agentId === f.request.id)).toBe(false);
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("recovers a cancellation whose metadata acknowledgement was lost", async () => {
  const f = await fixture();
  try {
    let workspaceId!: string;
    const form = createTaskForm();
    form.setTask(f.request.task);
    form.setConfig(f.request.config);
    for (const project of f.request.projects) form.toggleProject(project);
    const ids: string[] = [];
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: (input: TaskLaunch) => {
        ids.push(input.id);
        if (ids.length > 1) return launchTask(input, f.paseo, f);
        return launchTask(input, f.paseo, {
          ...f,
          cancel: async (request) => {
            expect(await f.cancel(request)).toBe("cancelled");
            throw new Error("Cancellation response lost");
          },
          create: async (request) => {
            workspaceId = request.workspace.id;
            return { error: "Model unavailable", workspaceId };
          },
        });
      },
    };
    expect(await form.submit(client)).toBeNull();
    expect(form.getState()).toMatchObject({ canRetry: true, error: "Model unavailable" });
    const workspace = f.paseo.workspaces.ref(workspaceId);
    expect((await workspace.refresh())?.metadata?.[CANCELLED_METADATA]).toBe(true);
    expect(await form.submit(client)).toBeNull();
    expect(form.getState()).toMatchObject({
      canRetry: false,
      error: expect.stringContaining("cancelled"),
    });
    expect(await workspace.refresh()).toBeNull();
    expect(await form.submit(client)).not.toBeNull();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("retries join slow startup without revalidating even with a skewed app clock", async () => {
  const f = await fixture();
  f.startup.hold = true;
  try {
    const original = launchTask(f.request, f.paseo, f, () => true);
    await Promise.race([f.startup.entered.promise, original]);
    expect(await f.paseo.agents.ref(f.request.id).refresh()).toBeNull();
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
    const validate = vi.fn(f.validate);
    const create = vi.fn(f.create);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      const retries = [1, -1].map((offset) => {
        clock.mockReturnValue(now + offset * 60 * 60 * 1000);
        return launchTask(f.request, f.paseo, { ...f, validate, create });
      });
      for (const result of await Promise.all(retries)) {
        expect(result).toMatchObject({ pending: true });
        expect(await f.paseo.workspaces.ref(result.workspaceId!).refresh()).not.toBeNull();
      }
      expect(validate).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
    f.startup.release.resolve();
    expect(await original).toMatchObject({ agentId: f.request.id });
    expect(await f.launch()).toEqual(await original);
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("the daemon binds a hidden workspace by ID even without the agent hook", async () => {
  const f = await fixture();
  try {
    await f.driver.disablePlugin("paseo-multi-project");
    const ws = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
    const actual = ws.current()!;
    const forged = f.paseo.workspaces.ref({
      ...actual,
      workspaceDirectory: f.request.projects[0]!.projectRootPath,
    });
    const agent = await forged.agents.create({
      config: { provider: f.request.config.provider + "/" + f.request.config.model },
      agentId: f.request.id,
    });
    const record = (await agent.refresh())!.agent;
    expect(record.workspaceId).toBe(ws.id);
    expect(record.cwd).toBe(actual.workspaceDirectory);
  } finally {
    await f.close();
  }
}, 60000);

test("a missing or delayed workspace hook cannot prevent a No project launch", async () => {
  const f = await fixture();
  const release = deferred();
  try {
    await f.driver.disablePlugin("paseo-multi-project");
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: { [RUN_METADATA]: f.request.id },
    });
    const workspace = coordinatorWorkspaceSchema.parse(ws.current());
    await f.driver.enablePlugin("paseo-multi-project");
    // Simulate the old workspace.create.after notification arriving only
    // after the new instance has submitted the coordinator.
    const late = release.promise.then(() =>
      ws.setMetadata({ "multi-project.directory": workspace.workspaceDirectory }),
    );
    try {
      expect((await ws.refresh())?.metadata?.["multi-project.directory"]).toBeUndefined();
      expect(await f.create({ task: f.request, workspace })).toEqual({
        agentId: f.request.id,
        workspaceId: ws.id,
      });
      expect((await f.paseo.agents.ref(f.request.id).refresh())?.agent.cwd).toBe(
        workspace.workspaceDirectory,
      );
    } finally {
      release.resolve();
      await late;
    }
    expect(await f.launch()).toEqual({ agentId: f.request.id, workspaceId: ws.id });
  } finally {
    await f.close();
  }
}, 60000);

test("a slow metadata acknowledgement leaves too little time to submit the coordinator", async () => {
  const f = await fixture();
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
  const send = vi.fn(async () => {
    throw new Error("unexpected submission");
  });
  const now = vi.spyOn(Date, "now");
  try {
    const delayed = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const handle = f.paseo.workspaces.ref(input);
          return {
            ...handle,
            agents: { create: send },
            async setMetadata(patch: Parameters<typeof handle.setMetadata>[0]) {
              await handle.setMetadata(patch);
              if (patch["multi-project.awaiting-hook"]) now.mockReturnValue(Date.now() + 16_000);
            },
          };
        },
      },
    };
    const form = createTaskForm();
    form.setTask(f.request.task);
    form.setConfig(f.request.config);
    for (const project of f.request.projects) form.toggleProject(project);
    let first: CoordinatorRequest | undefined;
    let cleared = false;
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: (input: TaskLaunch) =>
        launchTask(input, f.paseo, {
          ...f,
          async create(request) {
            if (first) return f.create(request);
            first = request;
            const result = await launches.create(request, delayed);
            now.mockRestore();
            const ws = await f.paseo.workspaces.ref(request.workspace.id).refresh();
            cleared = Boolean(ws && !ws.metadata?.["multi-project.awaiting-hook"]);
            return result;
          },
          cancel: (request) => launches.cancel(request, f.paseo),
        }),
    };
    expect(await form.submit(client)).toBeNull();
    expect(form.getState()).toMatchObject({
      background: false,
      canRetry: false,
      error: expect.stringContaining("not ready in time"),
    });
    expect(send).not.toHaveBeenCalled();
    expect(cleared).toBe(true);
    if (!first) throw new Error("Missing submission");
    expect(await f.paseo.workspaces.ref(first.workspace.id).refresh()).toBeNull();
    await expect(access(first.workspace.workspaceDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await f.create(first)).toMatchObject({ cancelled: true });
    const retried = await form.submit(client);
    expect(retried).not.toBeNull();
    expect(retried!.agentId).not.toBe(first.task.id);
    expect(retried!.workspaceId).not.toBe(first.workspace.id);
  } finally {
    now.mockRestore();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("a stopped waiter cannot consume a transport failure or launch its edited draft", async () => {
  const f = await fixture();
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory), 250);
  const release = deferred();
  const attached = deferred();
  const form = createTaskForm();
  form.setTask(f.request.task);
  form.setConfig(f.request.config);
  for (const project of f.request.projects) form.toggleProject(project);
  try {
    const interrupted = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const ws = f.paseo.workspaces.ref(input);
          return {
            ...ws,
            agents: {
              async create() {
                await release.promise;
                throw new Error("Coordinator connection lost");
              },
            },
          };
        },
      },
    };
    const prepare = vi.fn(async () => ({ id: f.request.id }));
    const validate = vi.fn(f.validate);
    let request!: CoordinatorRequest;
    const create = vi.fn((submission: CoordinatorRequest) => {
      request = submission;
      return launches.create(submission, interrupted);
    });
    let displayedAtReceipt: string | null = null;
    const acknowledge = vi.fn(async (receipt: Parameters<typeof launches.acknowledge>[0]) => {
      displayedAtReceipt = form.getState().error;
      return launches.acknowledge(receipt);
    });
    let count = 0;
    const client = {
      prepare,
      launch: (input: TaskLaunch, waiting: (waiting?: boolean) => boolean) =>
        launchTask(
          input,
          f.paseo,
          {
            validate,
            create,
            cancel: f.cancel,
            acknowledge,
            async wait(task) {
              const response = launches.wait(task);
              if (++count === 2) attached.resolve();
              return response;
            },
          },
          waiting,
        ),
    };
    const initial = form.submit(client);
    await attached.promise;
    form.stopWaiting();
    form.setTask("Edited local task");
    // A retry must respect the local submission even when its marker expires.
    const ws = f.paseo.workspaces.ref(request.workspace.id);
    await ws.setMetadata({
      "multi-project.awaiting-hook": {
        directory: request.workspace.workspaceDirectory,
        expiresAt: Date.now() - 1,
      },
    });
    expect(
      await launches.cancel({ runId: request.task.id, workspace: request.workspace }, f.paseo),
    ).toBe("pending");
    expect((await ws.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
    release.resolve();
    expect(await initial).toBeNull();
    expect(acknowledge).not.toHaveBeenCalled();
    const failure = await launches.wait(request.task);
    if (!failure || !("failureId" in failure)) throw new Error("Missing transport failure");
    // A disconnected reader and a repeated create cannot consume the error.
    expect(await launches.wait(request.task)).toEqual(failure);
    expect(await launches.create(request, f.paseo)).toEqual(failure);
    expect(await form.submit(client)).toBeNull();
    expect(displayedAtReceipt).toBe("Coordinator connection lost");
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith({
      runId: f.request.id,
      failureId: failure.failureId,
    });
    expect(form.getState()).toMatchObject({
      background: true,
      task: "Edited local task",
      error: "Coordinator connection lost",
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(launches.wait(request.task)).toBeNull();
    // An old acknowledgement must not clear a subsequent failure.
    const next = await launches.create(request, interrupted);
    expect(next).toMatchObject({ failureId: expect.any(String) });
    launches.acknowledge({ runId: f.request.id, failureId: failure.failureId });
    expect(await launches.wait(request.task)).toEqual(next);
    expect(
      await launches.cancel({ runId: request.task.id, workspace: request.workspace }, f.paseo),
    ).toBe("retained");
    // A restarted plugin can safely receive an old receipt over the real RPC.
    expect(await f.acknowledge({ runId: f.request.id, failureId: failure.failureId })).toEqual({});
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    release.resolve();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("unacknowledged transport failures expire and the cache stays bounded during a burst", async () => {
  const f = await fixture();
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
  try {
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: { [RUN_METADATA]: f.request.id },
    });
    const workspace = coordinatorWorkspaceSchema.parse(ws.current());
    const offline = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          return {
            ...f.paseo.workspaces.ref(input),
            refresh: async () => {
              throw new Error("Disconnected");
            },
          };
        },
      },
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = await launches.create({ task: f.request, workspace }, offline);
    expect(result).toMatchObject({ failureId: expect.any(String), message: "Disconnected" });
    vi.advanceTimersByTime(29 * 60_000);
    expect(launches.wait(f.request)).toEqual(result);
    vi.advanceTimersByTime(60_000);
    expect(launches.wait(f.request)).toBeNull();
    // A burst of disconnected clients is bounded even before the timers fire.
    const runs = Array.from({ length: 129 }, () => ({ ...f.request, id: crypto.randomUUID() }));
    for (const task of runs) {
      const owned = { ...workspace, metadata: { [RUN_METADATA]: task.id } };
      await launches.create({ task, workspace: owned }, offline);
    }
    expect(launches.wait(runs[0]!)).toBeNull();
    expect(launches.wait(runs[1]!)).toMatchObject({ message: "Disconnected" });
    vi.advanceTimersByTime(30 * 60_000);
    vi.useRealTimers();
    expect(await launches.cancel({ runId: f.request.id, workspace }, f.paseo)).toBe("cancelled");
  } finally {
    vi.useRealTimers();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("a lost submission survives failed preflights and reload with an expired legacy marker", async () => {
  const f = await fixture();
  const store = new AttachmentStore(f.attachmentDirectory);
  const launches = coordinatorLaunches(store, 250);
  const lost = deferred();
  try {
    const interrupted = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const handle = f.paseo.workspaces.ref(input);
          return {
            ...handle,
            agents: {
              async create() {
                await lost.promise;
                throw new Error("Transport interrupted");
              },
            },
          };
        },
      },
    };
    let submission!: CoordinatorRequest;
    const api = {
      ...f,
      acknowledge: async (receipt: Parameters<typeof launches.acknowledge>[0]) =>
        launches.acknowledge(receipt),
      wait: async (task: TaskLaunch) => launches.wait(task),
      create: (input: CoordinatorRequest) => {
        submission = input;
        return launches.create(input, interrupted);
      },
    };
    expect(await launchTask(f.request, f.paseo, api)).toMatchObject({ pending: true });
    const ws = f.paseo.workspaces.ref(submission.workspace.id);
    const marker = (await ws.refresh())?.metadata?.["multi-project.awaiting-hook"];
    expect(marker).toEqual({
      directory: submission.workspace.workspaceDirectory,
    });
    lost.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    // No listener was attached when the promise rejected.
    await expect(launchTask(f.request, f.paseo, api)).rejects.toThrow("Transport interrupted");
    expect(await launches.wait(f.request)).toBeNull();
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
    await expect(launchTask(f.request, f.paseo, f)).rejects.toThrow(
      /Enable Paseo tools.*workspace was kept/,
    );
    await access(submission.workspace.workspaceDirectory);
    // Expire only the handoff, without changing either machine's clock.
    await ws.setMetadata({
      "multi-project.awaiting-hook": {
        directory: submission.workspace.workspaceDirectory,
        expiresAt: Date.now() - 1,
      },
    });
    await f.driver.reloadPlugin("paseo-multi-project");
    await expect(launchTask(f.request, f.paseo, f)).rejects.toThrow(
      /Enable Paseo tools.*workspace was kept/,
    );
    expect((await ws.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
    await access(submission.workspace.workspaceDirectory);
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    lost.resolve();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("a retained launch retries immediately when tools are enabled again", async () => {
  const f = await fixture();
  try {
    let workspaceId!: string;
    const first = launchTask(f.request, f.paseo, {
      ...f,
      create: async (request) => {
        workspaceId = request.workspace.id;
        await f.paseo.workspaces
          .ref(workspaceId)
          .setMetadata({ "multi-project.awaiting-hook": true });
        await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
        return f.create(request);
      },
    });
    await expect(first).rejects.toThrow(/Enable Paseo tools.*workspace was kept/);
    const marker = (await f.paseo.workspaces.ref(workspaceId).refresh())?.metadata?.[
      "multi-project.awaiting-hook"
    ];
    expect(marker).toBe(true);
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
    expect(await f.wait(f.request)).toBeNull();
    expect(await f.launch()).toEqual({ agentId: f.request.id, workspaceId });
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("unload returns within the shutdown window while the provider remains blocked", async () => {
  const f = await fixture();
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
  f.startup.hold = true;
  try {
    const first = launchTask(f.request, f.paseo, {
      ...f,
      create: (request) => launches.create(request, f.paseo),
    });
    await f.startup.entered.promise;
    // The real hook runs in the isolated plugin process. This separate
    // caller never sees its acknowledgement and must bound its own wait.
    const before = performance.now();
    await launches.dispose();
    expect(performance.now() - before).toBeLessThan(1800);
    expect(await first).toMatchObject({ pending: true });
    expect(await f.paseo.agents.ref(f.request.id).refresh()).toBeNull();
    f.startup.release.resolve();
    await expect
      .poll(async () => (await f.paseo.agents.ref(f.request.id).refresh())?.agent.id)
      .toBe(f.request.id);
  } finally {
    f.startup.release.resolve();
    await f.close();
  }
}, 60000);

test("stock SDK reports missing records through metadata, commands and directory replay", async () => {
  const f = await fixture();
  try {
    const agent = f.paseo.agents.ref(f.request.id);
    await expect(agent.setMetadata({})).rejects.toThrow("Agent not found: " + f.request.id);
    expect((await agent.commands()).error).toBe("Agent not found: " + f.request.id);
    const create = () =>
      f.paseo.workspaces.create({
        source: { kind: "managed_directory" },
        idempotencyKey: "multi-project:" + f.request.id + ":context",
        metadata: { [RUN_METADATA]: f.request.id },
      });
    const ws = await create();
    await ws.archive();
    await expect(create()).rejects.toThrow(/^Directory not found: /);
  } finally {
    await f.close();
  }
}, 60000);

test("an abandoned registration marker cannot keep a failed retry pending after a restart", async () => {
  const f = await fixture();
  try {
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: { [RUN_METADATA]: f.request.id, "multi-project.registration-started": true },
    });
    const directory = ws.current()!.workspaceDirectory;
    await f.driver.reloadPlugin("paseo-multi-project");
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
    expect(
      await launchTask(f.request, f.paseo, { ...f, cancel: async () => "pending" as const }),
    ).toMatchObject({
      pending: true,
      workspaceId: ws.id,
      error: expect.stringContaining("Enable Paseo tools"),
    });
    const result = await launchTask(f.request, f.paseo, f);
    expect(result).toMatchObject({
      workspaceId: ws.id,
      retryWithNewIdentity: true,
      error: expect.stringContaining("Enable Paseo tools"),
    });
    expect(await ws.refresh()).toBeNull();
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await f.close();
  }
}, 60000);

test("a cancellation racing the creation hook cannot leave a pending marker", async () => {
  const f = await fixture();
  try {
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: {
        [RUN_METADATA]: f.request.id,
        "multi-project.awaiting-hook": true,
        "multi-project.registration-started": true,
      },
    });
    const workspace = coordinatorWorkspaceSchema.parse(ws.current());
    const directory = workspace.workspaceDirectory;
    const racing = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const handle = f.paseo.workspaces.ref(input);
          return {
            ...handle,
            async setMetadata(patch: Parameters<typeof handle.setMetadata>[0]) {
              await ws.setMetadata({ [CANCELLED_METADATA]: true });
              await handle.setMetadata(patch);
            },
          };
        },
      },
    };
    await expect(
      verifyCoordinatorDirectory(
        {
          request: {
            workspaceId: ws.id,
            config: { cwd: directory, provider: "codex" },
            metadata: { [LAUNCH_METADATA]: { runId: f.request.id, directory } },
          },
        },
        { paseo: racing, signal: new AbortController().signal },
      ),
    ).rejects.toThrow("launch was cancelled");
    const metadata = (await ws.refresh())!.metadata!;
    expect(metadata["multi-project.awaiting-hook"]).toBeUndefined();
    expect(metadata["multi-project.registration-started"]).toBeUndefined();
    expect(await f.cancel({ runId: f.request.id, workspace })).toBe("cancelled");
  } finally {
    await f.close();
  }
}, 60000);

test("Stop waiting leaves a failure between polls for Check again, even after edits", async () => {
  const f = await fixture();
  f.startup.hold = true;
  f.sessionFailures.remaining = 1;
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory), 250);
  const waiting = deferred();
  const respond = deferred();
  try {
    const form = createTaskForm();
    form.setTask("FAIL_COORDINATOR_START");
    form.setConfig(f.request.config);
    for (const project of f.request.projects) form.toggleProject(project);
    let request!: CoordinatorRequest;
    const cancel = vi.fn(f.cancel);
    const validate = vi.fn(f.validate);
    let polls = 0;
    const client = {
      prepare: vi.fn(async () => ({ id: f.request.id })),
      launch: (input: TaskLaunch, keepWaiting: (waiting?: boolean) => boolean) =>
        launchTask(
          input,
          f.paseo,
          {
            validate,
            cancel,
            acknowledge: async (receipt) => launches.acknowledge(receipt),
            create: (submission) => {
              request = submission;
              return launches.create(submission, f.paseo);
            },
            async wait(task) {
              if (++polls === 2) {
                waiting.resolve();
                await respond.promise;
              }
              return launches.wait(task);
            },
          },
          keepWaiting,
        ),
    };
    const first = form.submit(client);
    await Promise.all([f.startup.entered.promise, waiting.promise]);
    form.stopWaiting();
    form.setTask("New draft");
    expect(form.getState()).toMatchObject({ background: true, canRetry: true, task: "New draft" });
    f.startup.release.resolve();
    const ws = f.paseo.workspaces.ref(request.workspace.id);
    await expect
      .poll(async () => await launches.wait(request.task))
      .toMatchObject({
        error: expect.stringContaining("Test provider rejected coordinator startup"),
      });
    respond.resolve();
    expect(await first).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
    expect(await ws.refresh()).not.toBeNull();
    expect(await form.submit(client)).toBeNull();
    expect(form.getState()).toMatchObject({
      error: expect.stringContaining("Test provider rejected coordinator startup"),
      task: "New draft",
      canRetry: false,
      background: false,
    });
    expect(client.prepare).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await ws.refresh()).toBeNull();
    await expect(access(request.workspace.workspaceDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    respond.resolve();
    f.startup.release.resolve();
    await launches.dispose();
    await f.close();
  }
}, 60000);

function delaySubmission(
  f: Awaited<ReturnType<typeof fixture>>,
  entered: ReturnType<typeof deferred<void>>,
  release: ReturnType<typeof deferred<void>>,
) {
  return {
    ...f.paseo,
    workspaces: {
      ...f.paseo.workspaces,
      ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
        const ws = f.paseo.workspaces.ref(input);
        return {
          ...ws,
          agents: {
            async create(options: Parameters<typeof ws.agents.create>[0]) {
              entered.resolve();
              await release.promise;
              return ws.agents.create(options);
            },
          },
        };
      },
    },
  };
}

test("a reloaded plugin protects a full image submission still in transit", async () => {
  const f = await fixture();
  const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
  const entered = deferred();
  const release = deferred();
  try {
    const header = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    const data = Buffer.alloc(MAX_TASK_ATTACHMENT_BYTES / MAX_ATTACHMENTS);
    header.copy(data);
    const attachments = [];
    for (let i = 0; i < MAX_ATTACHMENTS; i++) {
      const file = path.join(f.root, "image-" + i + ".png");
      await writeFile(file, data);
      attachments.push(attachmentSchema.parse(await f.rpc("attachments.import", { path: file })));
    }

    const task = { ...f.request, attachments };
    const delayed = delaySubmission(f, entered, release);
    let request!: CoordinatorRequest;
    const starting = launchTask(task, f.paseo, {
      ...f,
      create(input) {
        request = input;
        return launches.create(input, delayed);
      },
    });
    await entered.promise;
    await launches.dispose();
    expect(await starting).toMatchObject({ pending: true });
    await f.driver.reloadPlugin("paseo-multi-project");
    const ws = f.paseo.workspaces.ref(request.workspace.id);
    // The old instance has stopped. A failed retry cannot prove that the
    // request was lost just because the daemon has no agent yet.
    await expect(
      launchTask(task, f.paseo, {
        ...f,
        validate: async () => {
          throw new Error("Model unavailable");
        },
      }),
    ).rejects.toThrow(/Model unavailable.*workspace was kept/);
    const metadata = (await ws.refresh())?.metadata;
    expect(metadata?.["multi-project.awaiting-hook"]).toEqual({
      directory: request.workspace.workspaceDirectory,
    });
    expect(metadata?.[CANCELLED_METADATA]).toBeUndefined();
    await access(request.workspace.workspaceDirectory);
    release.resolve();
    const prompt = await f.firstPrompt.promise;
    if (typeof prompt === "string") throw new Error("Missing images");
    const images = prompt.filter((b) => b.type === "image");
    expect(images.reduce((sum, b) => sum + Buffer.byteLength(b.data, "base64"), 0)).toBe(
      MAX_TASK_ATTACHMENT_BYTES,
    );
    expect(await launchTask(task, f.paseo, f)).toEqual({ agentId: task.id, workspaceId: ws.id });
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    release.resolve();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("unload drains a submitted creation and protects its directory while hooks are closed", async () => {
  const f = await fixture();
  const store = new AttachmentStore(f.attachmentDirectory);
  const launches = coordinatorLaunches(store);
  const entered = deferred();
  const release = deferred();
  try {
    let submission!: CoordinatorRequest;
    const delayed = delaySubmission(f, entered, release);
    const first = launchTask(f.request, f.paseo, {
      ...f,
      create: (input) => {
        submission = input;
        return launches.create(input, delayed);
      },
    });
    await entered.promise;
    let drained = false;
    const draining = launches.dispose().then(() => {
      drained = true;
    });
    expect(await first).toMatchObject({ pending: true });
    await f.driver.disablePlugin("paseo-multi-project");
    const next = coordinatorLaunches(store);
    const request = { runId: f.request.id, workspace: submission.workspace };
    // A forged retry must fail before submission even without the hook.
    // It must also leave the genuine request's delivery protection intact.
    const forged = {
      ...submission,
      workspace: {
        ...submission.workspace,
        workspaceDirectory: f.request.projects[0]!.projectRootPath,
      },
    };
    // Match the server connection, which cannot list No project workspaces.
    const hidden = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          return { ...f.paseo.workspaces.ref(input), refresh: async () => null };
        },
      },
    };
    expect(await next.create(forged, hidden)).toMatchObject({
      error: expect.stringContaining("directory does not match"),
    });
    expect(await next.cancel(request, f.paseo)).toBe("retained");
    expect(drained).toBe(false);
    await access(submission.workspace.workspaceDirectory);
    release.resolve();
    await draining;
    expect(await next.cancel(request, f.paseo)).toBe("registered");
    const agent = (await f.paseo.agents.ref(f.request.id).refresh())!.agent;
    expect(agent.workspaceId).toBe(submission.workspace.id);
    expect(agent.metadata?.[LAUNCH_METADATA]).toBeUndefined();
    await access(submission.workspace.workspaceDirectory);
    await next.dispose();
  } finally {
    release.resolve();
    await launches.dispose();
    await f.close();
  }
}, 60000);

test("unloading during final validation prevents submission after the hook is removed", async () => {
  const f = await fixture();
  const store = new AttachmentStore(f.attachmentDirectory);
  const launches = coordinatorLaunches(store);
  const entered = deferred();
  const release = deferred();
  const submitted = vi.fn();
  const paseo = {
    ...f.paseo,
    workspaces: {
      ...f.paseo.workspaces,
      ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
        const ws = f.paseo.workspaces.ref(input);
        return {
          ...ws,
          agents: {
            create: async () => {
              submitted();
              throw new Error("submitted");
            },
          },
        };
      },
    },
  };
  vi.spyOn(store, "resolve").mockImplementation(async () => {
    entered.resolve();
    await release.promise;
    return [];
  });
  try {
    const request = launchTask(f.request, f.paseo, {
      ...f,
      create: (input) => launches.create(input, paseo),
    });
    await entered.promise;
    launches.dispose();
    expect(await request).toMatchObject({ pending: true });
    release.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(submitted).not.toHaveBeenCalled();
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    release.resolve();
    launches.dispose();
    await f.close();
  }
}, 60000);

test("duplicate run metadata checks registration without archiving either workspace", async () => {
  const f = await fixture();
  try {
    const create = () =>
      f.paseo.workspaces.create({
        source: { kind: "managed_directory" },
        metadata: { [RUN_METADATA]: f.request.id },
      });
    const first = await create();
    const second = await create();
    const cancel = vi.fn(f.cancel);
    const result = await launchTask(f.request, f.paseo, {
      ...f,
      cancel,
      validate: async () => {
        throw new Error("Model unavailable");
      },
    });
    expect(cancel).toHaveBeenCalledWith({ runId: f.request.id, workspace: null });
    expect(result).toMatchObject({
      retryWithNewIdentity: true,
      error: expect.stringContaining("Several workspaces"),
    });
    for (const ws of [first, second]) {
      expect((await ws.refresh())?.id).toBe(ws.id);
      expect(ws.metadata?.[CANCELLED_METADATA]).toBeUndefined();
    }
  } finally {
    await f.close();
  }
}, 60000);

test.each([false, true])(
  "a fresh plugin waits for registration after losing the original creation request, fail=%s",
  async (fail) => {
    const f = await fixture();
    f.startup.hold = true;
    f.sessionFailures.remaining = fail ? 1 : 0;
    const input = fail ? { ...f.request, task: "FAIL_COORDINATOR_START" } : f.request;
    try {
      let request!: CoordinatorRequest;
      const original = launchTask(input, f.paseo, {
        ...f,
        create: async (submission) => {
          request = submission;
          await f.create(submission);
          throw new Error("Lost creation reply");
        },
      }).catch((error) => error);
      await Promise.race([f.startup.entered.promise, original]);
      const ws = f.paseo.workspaces.ref(request.workspace.id);
      await f.driver.reloadPlugin("paseo-multi-project");
      let settled = false;
      const retry = launchTask(input, f.paseo, {
        ...f,
        validate: async () => {
          throw new Error("Provider unavailable");
        },
      }).finally(() => {
        settled = true;
      });
      await expect
        .poll(async () => (await ws.refresh())?.metadata?.[CANCELLED_METADATA])
        .toBe(true);
      expect(settled).toBe(false);
      expect(await f.paseo.agents.ref(input.id).refresh()).toBeNull();
      await access(request.workspace.workspaceDirectory);
      f.startup.release.resolve();
      await original;
      if (fail) {
        expect(await retry).toMatchObject({
          retryWithNewIdentity: true,
          workspaceId: ws.id,
          error: "Provider unavailable",
        });
        expect(await ws.refresh()).toBeNull();
        await expect(access(request.workspace.workspaceDirectory)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } else {
        expect(await retry).toEqual({ agentId: input.id, workspaceId: ws.id });
        expect(await ws.refresh()).not.toBeNull();
      }
    } finally {
      await f.close();
    }
  },
  60000,
);

test("metadata writes wait for registration and stalled provider calls return pending", async () => {
  const f = await fixture();
  f.startup.hold = true;
  const store = new AttachmentStore(f.attachmentDirectory);
  const resolve = vi.spyOn(store, "resolve");
  const launches = coordinatorLaunches(store, 500);
  const reloaded = coordinatorLaunches(store, 500);
  try {
    let submission!: CoordinatorRequest;
    const starting = launchTask(f.request, f.paseo, {
      ...f,
      create: (request) => {
        submission = request;
        return launches.create(request, f.paseo);
      },
    });
    expect(await starting).toMatchObject({ pending: true });
    await f.startup.entered.promise;
    const retries = await Promise.all(
      Array.from({ length: 20 }, () => launches.create(submission, f.paseo)),
    );
    expect(retries.every((result) => "pending" in result)).toBe(true);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(f.launches.filter((l) => l.context?.agentId === f.request.id)).toHaveLength(1);

    // Exercise the ordering directly, independently of the plugin's timeout.
    const agent = f.paseo.agents.ref(f.request.id);
    let commandsSettled = false;
    const listing = agent.commands().then(() => {
      commandsSettled = true;
    });
    let settled = false;
    const write = agent.setMetadata({}).then(() => {
      settled = true;
    });
    const workspace = f.paseo.workspaces.ref(submission.workspace.id);
    const request = { runId: f.request.id, workspace: submission.workspace };
    expect(await launches.cancel(request, f.paseo)).toBe("pending");
    expect((await workspace.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
    expect((await workspace.refresh())?.metadata?.["multi-project.awaiting-hook"]).toBeUndefined();
    // Simulate a future host returning a premature missing-agent code
    // on a fresh instance, even though its creation hook admitted this run.
    const earlyMiss = {
      ...f.paseo,
      agents: {
        ...f.paseo.agents,
        ref(id: Parameters<typeof f.paseo.agents.ref>[0]) {
          return {
            ...f.paseo.agents.ref(id),
            setMetadata: async () => {
              throw Object.assign(new Error("No record yet"), { code: "AGENT_NOT_FOUND" });
            },
          };
        },
      },
    };
    expect(await reloaded.cancel(request, earlyMiss)).toBe("pending");
    expect(await workspace.refresh()).not.toBeNull();
    await access(submission.workspace.workspaceDirectory);
    launches.dispose();
    expect(await reloaded.cancel(request, f.paseo)).toBe("pending");
    expect((await workspace.refresh())?.metadata?.[CANCELLED_METADATA]).toBe(true);
    expect(await agent.refresh()).toBeNull();
    expect(settled).toBe(false);
    await access(submission.workspace.workspaceDirectory);

    // A second cancellation joins the same registration check.
    const waiting = reloaded.cancel(request, f.paseo);
    reloaded.dispose();
    expect(await waiting).toBe("pending");
    expect(settled).toBe(false);
    expect(commandsSettled).toBe(false);
    f.startup.release.resolve();
    await Promise.all([write, listing]);
    expect(commandsSettled).toBe(true);
    expect(settled).toBe(true);
    expect(await f.launch()).toEqual({ agentId: f.request.id, workspaceId: workspace.id });
    expect((await workspace.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
  } finally {
    launches.dispose();
    reloaded.dispose();
    await f.close();
  }
}, 60000);

test("recognizes missing agents by name, code or SDK wording and preserves unrelated failures", async () => {
  const f = await fixture();
  try {
    const launches = coordinatorLaunches(new AttachmentStore(f.attachmentDirectory));
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: { [RUN_METADATA]: f.request.id },
    });
    const request = {
      runId: f.request.id,
      workspace: coordinatorWorkspaceSchema.parse(ws.current()),
    };
    const reject = (error: Error) =>
      launches.cancel(request, {
        ...f.paseo,
        agents: {
          ...f.paseo.agents,
          ref(id) {
            return {
              ...f.paseo.agents.ref(id),
              setMetadata: async () => {
                throw error;
              },
            };
          },
        },
      });
    for (const error of [
      Object.assign(new Error("No matching record"), { name: "AgentNotFoundError" }),
      Object.assign(new Error("No matching record"), { code: "AGENT_NOT_FOUND" }),
      new Error(`No such agent: ${f.request.id}`),
    ])
      expect(await reject(error)).toBe("cancelled");
    for (const error of [
      new Error("Agent not found: unrelated"),
      Object.assign(new Error("Agent not found"), { code: "DAEMON_REQUEST_TIMEOUT" }),
      new Error("Connection interrupted"),
    ])
      await expect(reject(error)).rejects.toBe(error);
  } finally {
    await f.close();
  }
}, 60000);

test("a coordinator created with hooks unloaded reopens after registration wins cancellation", async () => {
  const f = await fixture();
  try {
    const ws = await f.paseo.workspaces.create({
      source: { kind: "managed_directory" },
      metadata: { [RUN_METADATA]: f.request.id },
    });
    const workspace = coordinatorWorkspaceSchema.parse(ws.current());
    await f.driver.disablePlugin("paseo-multi-project");
    await createCoordinator(
      { task: f.request, workspace },
      f.paseo,
      new AttachmentStore(f.attachmentDirectory),
    );
    const agent = f.paseo.agents.ref(f.request.id);
    expect((await agent.refresh())?.agent.metadata?.[LAUNCH_METADATA]).toBeDefined();
    await f.driver.enablePlugin("paseo-multi-project");
    expect(await f.cancel({ runId: f.request.id, workspace })).toBe("registered");
    expect((await ws.refresh())?.metadata?.[CANCELLED_METADATA]).toBeUndefined();
    expect((await agent.refresh())?.agent.metadata?.[LAUNCH_METADATA]).toBeUndefined();
    f.coordinator.resolve();
    await agent.waitForFinish(10000);
    const manager = f.daemon.daemon.agentManager;
    await manager.closeAgent(f.request.id);
    expect((await manager.createAgentFromRecord(f.request.id)).id).toBe(f.request.id);
    expect((await f.tools(f.request.id)).names()).toContain(DISCOVERY_TOOL);
  } finally {
    await f.close();
  }
}, 60000);

test("checks registration after a lost workspace reply and archival before replay", async () => {
  const f = await fixture();
  try {
    let workspaceId!: string;
    const disconnected = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        async create(options: Parameters<typeof f.paseo.workspaces.create>[0]) {
          workspaceId = (await f.paseo.workspaces.create(options)).id;
          throw new Error("Workspace reply lost");
        },
      },
    };
    await expect(launchTask(f.request, disconnected, f)).rejects.toThrow("Workspace reply lost");
    expect((await f.paseo.workspaces.ref(workspaceId).archive()).archivedAt).toBeTruthy();
    await f.driver.reloadPlugin("paseo-multi-project");
    const reloaded = structuredClone(f.request);
    expect(
      await launchTask(reloaded, f.paseo, { ...f, cancel: async () => "pending" as const }),
    ).toMatchObject({ pending: true });
    expect(await launchTask(reloaded, f.paseo, f)).toMatchObject({
      retryWithNewIdentity: true,
      workspaceId: null,
      error: expect.stringContaining("workspace is gone"),
    });
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("structured directory errors after reload only reset an absent run", async () => {
  const f = await fixture();
  try {
    let code = "DAEMON_REQUEST_TIMEOUT";
    const host = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        create: async () => {
          throw Object.assign(new Error("Workspace could not be opened"), { code });
        },
      },
    };
    const cancel = vi.fn(f.cancel);
    await expect(launchTask(f.request, host, { ...f, cancel })).rejects.toThrow(
      "could not be opened",
    );
    expect(cancel).not.toHaveBeenCalled();
    code = "DIRECTORY_NOT_FOUND";
    expect(await launchTask(structuredClone(f.request), host, { ...f, cancel })).toMatchObject({
      retryWithNewIdentity: true,
      workspaceId: null,
    });
    expect(cancel).toHaveBeenCalledWith({ runId: f.request.id, workspace: null });
  } finally {
    await f.close();
  }
}, 60000);

test("an unchanged retry recovers from an already archived launch workspace", async () => {
  const f = await fixture();
  try {
    const form = createTaskForm();
    form.setTask(f.request.task);
    form.setConfig(f.request.config);
    for (const project of f.request.projects) form.toggleProject(project);
    const ids: string[] = [];
    let delayed!: CoordinatorRequest;
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: (input: TaskLaunch) => {
        ids.push(input.id);
        if (ids.length > 1) return launchTask(input, f.paseo, f);
        return launchTask(input, f.paseo, {
          ...f,
          create: async (request) => {
            delayed = request;
            throw new Error("Request lost");
          },
        });
      },
    };
    expect(await form.submit(client)).toBeNull();
    const ws = f.paseo.workspaces.ref(delayed.workspace.id);
    expect((await ws.archive()).archivedAt).toBeTruthy();
    expect(await ws.refresh()).toBeNull();
    expect(await form.submit(client)).toBeNull();
    expect(form.getState()).toMatchObject({
      canRetry: false,
      error: expect.stringContaining("workspace is gone"),
    });
    expect(await f.create(delayed)).toMatchObject({ cancelled: true });
    expect(await form.submit(client)).not.toBeNull();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("reopening a coordinator without a provider session skips the initial placement check", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const agent = f.paseo.agents.ref(coordinator.agentId);
    expect((await agent.refresh())!.agent.metadata?.["multi-project.launch"]).toBeUndefined();
    f.coordinator.resolve();
    await agent.waitForFinish(10000);
    // Older coordinators may still carry a path from before a workspace move.
    await agent.setMetadata({ "multi-project.coordinator-directory": path.join(f.root, "old") });
    const manager = f.daemon.daemon.agentManager;
    await manager.closeAgent(coordinator.agentId);
    const ws = f.paseo.workspaces.ref(coordinator.workspaceId);
    await ws.setMetadata({ [CANCELLED_METADATA]: true });
    // Exercise Paseo's no-session fallback directly, preserving the stored agent.
    const reopened = await manager.createAgentFromRecord(coordinator.agentId);
    expect(reopened.id).toBe(coordinator.agentId);
    expect((await f.tools(coordinator.agentId)).names()).toContain(DISCOVERY_TOOL);
  } finally {
    await f.close();
  }
}, 60000);

test.each([false, true])(
  "failed retry preflight cleans only the unsubmitted run and blocks a delayed request, files=%s",
  async (hasFiles) => {
    const f = await fixture();
    try {
      const other = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
      let lost!: CoordinatorRequest;
      await expect(
        launchTask(f.request, f.paseo, {
          ...f,
          create: async (request) => {
            lost = request;
            throw new Error("Request lost");
          },
        }),
      ).rejects.toThrow("Request lost");
      const workspace = f.paseo.workspaces.ref(lost.workspace.id);
      expect(await workspace.refresh()).not.toBeNull();
      const file = path.join(lost.workspace.workspaceDirectory, "keep.txt");
      if (hasFiles) await writeFile(file, "Keep this file");
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
      const retry = await launchTask(f.request, f.paseo, f);
      expect(retry).toMatchObject({
        retryWithNewIdentity: true,
        workspaceId: workspace.id,
        error: expect.stringContaining("Enable Paseo tools"),
      });
      if (hasFiles) {
        expect(await workspace.refresh()).not.toBeNull();
        expect(await readFile(file, "utf8")).toBe("Keep this file");
      } else {
        expect(await workspace.refresh()).toBeNull();
        await expect(access(lost.workspace.workspaceDirectory)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
      expect(await other.refresh()).not.toBeNull();
      await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: true } });
      expect(await f.create(lost)).toMatchObject({ cancelled: true, workspaceId: workspace.id });
      expect((await f.paseo.agents.list()).entries).toEqual([]);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("recovers a delayed submission that registers just before cancellation", async () => {
  const f = await fixture();
  try {
    let delayed!: CoordinatorRequest;
    await expect(
      launchTask(f.request, f.paseo, {
        ...f,
        create: async (request) => {
          delayed = request;
          throw new Error("Request delayed");
        },
      }),
    ).rejects.toThrow("Request delayed");
    const result = await launchTask(f.request, f.paseo, {
      ...f,
      cancel: async (request) => {
        await f.create(delayed);
        return f.cancel(request);
      },
      validate: async () => {
        throw new Error("Provider unavailable");
      },
    });
    expect(result).toEqual({ agentId: f.request.id, workspaceId: delayed.workspace.id });
    expect(
      (await f.paseo.workspaces.ref(delayed.workspace.id).refresh())?.metadata?.[
        CANCELLED_METADATA
      ],
    ).toBeUndefined();
    expect((await f.paseo.agents.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("accepts new host statuses, script descriptors and optional project display fields", async () => {
  const f = await fixture();
  try {
    const result = await launchTask(f.request, f.paseo, {
      ...f,
      create: async (request) => {
        const workspace = coordinatorWorkspaceSchema.parse({
          ...request.workspace,
          status: "new-host-state",
          scripts: [{ name: "default" }],
          projectDisplayName: "No project",
          future: { value: 1 },
        });
        expect(workspace.future).toEqual({ value: 1 });
        return f.create({ ...request, workspace });
      },
    });
    expect(result).toHaveProperty("agentId", f.request.id);
  } finally {
    await f.close();
  }
}, 60000);

test("rejects a forged coordinator directory before opening a provider session", async () => {
  const f = await fixture();
  try {
    const result = await launchTask(f.request, f.paseo, {
      ...f,
      create: (request) =>
        f.create({
          ...request,
          workspace: {
            ...request.workspace,
            workspaceDirectory: f.request.projects[0]!.projectRootPath,
          },
        }),
    });
    expect(result).toMatchObject({
      retryWithNewIdentity: true,
      error: expect.stringContaining("directory does not match"),
    });
    expect(f.launches.some(({ context }) => context?.agentId === f.request.id)).toBe(false);
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("rejects forged Local placement and mismatched host metadata", async () => {
  const f = await fixture();
  try {
    const project = f.request.projects[0]!;
    const local = await f.paseo.workspaces.create({
      source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
      metadata: { [RUN_METADATA]: f.request.id },
    });
    const other = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
    for (const handle of [local, other]) {
      const workspace = coordinatorWorkspaceSchema.parse({
        ...handle.current(),
        workspaceKind: "directory",
        projectId: null,
        metadata: { [RUN_METADATA]: f.request.id },
      });
      await expect(f.create({ task: f.request, workspace })).rejects.toThrow(
        /No project workspace|does not match/,
      );
    }
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("rechecks attachment integrity after workspace creation and keeps image bytes off the RPC", async () => {
  const f = await fixture();
  try {
    const file = attachmentSchema.parse(
      await f.rpc("attachments.upload", {
        fileName: "reference.png",
        mimeType: "image/png",
        data: Buffer.from("original").toString("base64"),
      }),
    );
    const input = { ...f.request, attachments: [file] };
    const [stored] = await new AttachmentStore(f.attachmentDirectory).resolve([file]);
    expect(await f.rpc(validateLaunchRpc.name, input)).toEqual({});
    const result = await launchTask(input, f.paseo, {
      ...f,
      create: async (request) => {
        await writeFile(stored!.path, "modified");
        return f.create(request);
      },
    });
    expect(result).toMatchObject({
      retryWithNewIdentity: true,
      error: expect.stringContaining("Attachment contents changed"),
    });
    expect(await f.paseo.workspaces.ref(result.workspaceId!).refresh()).toBeNull();
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("keeps a coordinator directory containing files during optional cleanup", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const workspace = f.paseo.workspaces.ref(coordinator.workspaceId);
    const file = path.join((await workspace.refresh())!.workspaceDirectory, "keep.txt");
    await writeFile(file, "Keep this file");
    const result = await archiveTask(
      { agentId: coordinator.agentId, archiveWorkers: true, archiveEmptyWorkspaces: true },
      f.paseo,
    );
    expect(result.workspaceCleanupErrors).toEqual([]);
    expect(await workspace.refresh()).toMatchObject({ projectId: null });
    expect(await readFile(file, "utf8")).toBe("Keep this file");
  } finally {
    await f.close();
  }
}, 60000);

test("keeps an unrelated empty No project directory even when it hosts a worker", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const other = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
    await other.agents.create({
      parent: coordinator.agentId,
      config: { provider: "codex/gpt-5.4-mini" },
    });
    await archiveTask(
      { agentId: coordinator.agentId, archiveWorkers: true, archiveEmptyWorkspaces: true },
      f.paseo,
    );
    expect(await other.refresh()).toMatchObject({ projectId: null });
    expect(await f.paseo.workspaces.ref(coordinator.workspaceId).refresh()).toBeNull();
  } finally {
    await f.close();
  }
}, 60000);

test("still lists and archives existing project-based coordinators alongside No project tasks", async () => {
  const f = await fixture();
  try {
    const project = f.request.projects[0]!;
    const local = await f.paseo.workspaces.create({
      source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
    });
    const legacy = await local.agents.create({
      config: { provider: "codex/gpt-5.4-mini" },
      labels: { [TASK_LABEL]: "true" },
    });
    const current = await f.launch();
    expect((await listTasks(f.paseo)).tasks.map((task) => task.id)).toEqual(
      expect.arrayContaining([legacy.id, current.agentId]),
    );
    await archiveTask(
      { agentId: legacy.id, archiveWorkers: true, archiveEmptyWorkspaces: true },
      f.paseo,
    );
    expect(await local.refresh()).toBeNull();
    expect((await listTasks(f.paseo)).tasks.map((task) => task.id)).toEqual([current.agentId]);
  } finally {
    await f.close();
  }
}, 60000);

test("keeps an unchanged launch retry stable after a registry project rename", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const projectId = f.request.projects[0]!.projectId;
    await f.driver.renameProject(projectId, "Renamed after launch");
    expect(
      (await f.paseo.projects.list()).projects.find((p) => p.projectId === projectId)
        ?.projectCustomName,
    ).toBe("Renamed after launch");
    expect(await f.launch()).toEqual(coordinator);
    expect(
      f.launches.filter((launch) => launch.context?.agentId === coordinator.agentId),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("opens coordinators with invalid input and their children", async () => {
  const f = await fixture(true);
  try {
    const workspace = await f.paseo.workspaces.create({
      source: { kind: "directory", path: f.request.projects[0]!.projectRootPath },
    });
    const coordinator = await workspace.agents.create({
      config: { provider: "codex/gpt-5.4-mini" },
      labels: { [PLUGIN_LABEL]: "true", [INPUT_LABEL]: "invalid JSON" },
    });
    const tools = await f.tools(coordinator.id);
    expect(tools.names()).toContain(DISCOVERY_TOOL);
    expect(tools.names()).not.toContain(ATTACHMENTS_TOOL);
    const child = await workspace.agents.create({
      config: { provider: "codex/gpt-5.4-mini" },
      parent: coordinator.id,
    });
    expect((await f.tools(child.id)).names()).not.toContain(ATTACHMENTS_TOOL);
  } finally {
    await f.close();
  }
}, 60000);

test.each([false, true])(
  `stock ${PASEO_VERSION} plugin orchestration over native=%s`,
  async (native) => {
    for (const name of ["client", "plugin", "protocol", "server"]) {
      expect(
        JSON.parse(
          readFileSync(
            new URL(`../node_modules/@getpaseo/${name}/package.json`, import.meta.url),
            "utf8",
          ),
        ).version,
      ).toBe(PASEO_VERSION);
    }
    const f = await fixture(native);
    try {
      const request = {
        ...f.request,
        isolation: native ? ("worktree" as const) : ("local" as const),
      };
      const coordinator = await f.launch(request);
      expect(await f.launch(request)).toEqual(coordinator);
      const context = await f.paseo.workspaces.ref(coordinator.workspaceId).refresh();
      expect(context).toMatchObject({
        projectId: null,
        projectRootPath: null,
        title: f.request.task,
      });
      expect((await f.paseo.agents.ref(coordinator.agentId).refresh())?.project).toBeNull();
      const launch = f.launches.find((item) => item.context?.agentId === coordinator.agentId);
      expect(launch?.config.cwd).toBe(context!.workspaceDirectory);
      expect(f.projects.map((project) => project.projectRootPath)).not.toContain(
        launch!.config.cwd,
      );
      const tools = await f.tools(coordinator.agentId);
      expect(tools.names()).toContain(DISCOVERY_TOOL);
      expect(tools.names()).not.toContain("list_projects");
      const discovery = await tools.invoke(DISCOVERY_TOOL, {});
      expect(discovery.structuredContent).toEqual({
        projects: sortProjects(f.projects).map((p) => ({
          projectId: p.projectId,
          name: p.projectCustomName || p.projectDisplayName,
          path: p.projectRootPath,
          kind: p.projectKind,
        })),
      });
      const ordinary = await f.plainAgent();
      const ordinaryTools = await f.tools(ordinary.id);
      expect(ordinaryTools.names()).not.toContain(DISCOVERY_TOOL);
      const initialPrompt = await deadline(f.firstPrompt.promise, "coordinator prompt");
      const promptText =
        typeof initialPrompt === "string"
          ? initialPrompt
          : initialPrompt
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("\n");
      expect(promptText).toContain(`isolation: "${request.isolation}"`);
      expect(promptText).toContain("Your coordinator workspace has no project.");
      const workerConfig = JSON.parse(
        promptText
          .split("Worker create_agent configuration (JSON):\n\n")[1]!
          .split("\n\nUser task (verbatim, from here to the end of this message):")[0]!,
      );
      expect(workerConfig).toEqual({
        provider: "codex/gpt-5.4-mini",
        settings: { modeId: "bypassPermissions" },
      });
      expect(promptText).toContain("default completion notifications for attached children");
      expect(promptText).not.toMatch(/\b(?:notifyOnFinish|subscribe)\b/);
      const children = [];
      for (const [index, project] of f.request.projects.entries()) {
        const workspace = await tools.invoke("create_workspace", {
          projectId: project.projectId,
          path: project.projectRootPath,
          isolation: request.isolation,
        });
        expect(workspace.isError).not.toBe(true);
        const workspaceId = (workspace.structuredContent as { workspaceId: string }).workspaceId;
        expect(await f.paseo.workspaces.ref(workspaceId).refresh()).toMatchObject({
          projectId: project.projectId,
        });
        const child = await tools.invoke("create_agent", {
          ...workerConfig,
          workspaceId,
          title: `Worker ${index + 1}`,
          initialPrompt: `WORKER ${index + 1}`,
        });
        expect(child.isError).not.toBe(true);
        children.push((child.structuredContent as { agentId: string }).agentId);
      }
      await Promise.all(
        children.map((id) => f.daemon.daemon.agentManager.waitForAgentRunStart(id)),
      );
      const idleSignals = children.map((id) => {
        const signal = deferred();
        const remove = f.daemon.daemon.agentManager.subscribe(
          (event) => {
            if (
              event.type === "agent_state" &&
              event.agent.id === id &&
              event.agent.lifecycle === "idle"
            ) {
              remove();
              signal.resolve();
            }
          },
          { replayState: false },
        );
        return signal.promise;
      });
      // The coordinator yields after dispatch, as required by the orchestration prompt.
      const yielded = f.paseo.agents.ref(coordinator.agentId).waitForFinish(10000);
      f.coordinator.resolve();
      await yielded;
      f.workers.resolve();
      await deadline(f.firstSteer.promise, "first completion notification");
      await deadline(Promise.all(idleSignals), "worker completion");
      f.releaseSteer.resolve();
      await deadline(f.bothDelivered.promise, "both completion notifications");
      expect(
        Array.from(f.notifications.join("\n").matchAll(/kind="agent-notification"/g)),
      ).toHaveLength(2);
      for (const id of children) {
        expect(f.notifications.filter((p) => p.includes(id))).toHaveLength(1);
        const agent = await f.paseo.agents.ref(id).refresh();
        expect(agent!.agent.labels["paseo.parent-agent-id"]).toBe(coordinator.agentId);
      }
      const list = await listTasks(f.paseo);
      expect(list.tasks.filter((t) => t.id === coordinator.agentId)).toEqual([
        expect.objectContaining({
          workers: expect.arrayContaining(children.map((id) => expect.objectContaining({ id }))),
        }),
      ]);
      const all = await f.paseo.agents.list();
      expect(all.entries.filter((e) => e.agent.labels[TASK_LABEL] === "true")).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("stock host rejects stale projects and disabled tools without creating a coordinator", async () => {
  const f = await fixture();
  try {
    await expect(
      f.launch({
        ...f.request,
        projects: [{ ...f.request.projects[0]!, projectRootPath: "/changed" }],
      }),
    ).rejects.toThrow("changed");
    await f.driver.patchDaemonConfig({ mcp: { injectIntoAgents: false } });
    await expect(f.launch()).rejects.toThrow("Enable Paseo tools");
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

async function deadline<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("a clean distributable loads without the plugin's development node_modules", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const scratch = await mkdtemp(join(tmpdir(), "paseo-plugin-package-"));
  try {
    const packed = JSON.parse(
      execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", scratch], {
        encoding: "utf8",
      }),
    );
    const artifact = Array.isArray(packed)
      ? packed[0]
      : (Object.values(packed)[0] as { filename: string });
    execFileSync("tar", ["-xzf", join(scratch, artifact.filename), "-C", scratch]);
    const directory = join(scratch, "package");
    await expect(access(join(directory, "node_modules"))).rejects.toThrow();
    const f = await fixture(false, directory);
    try {
      const iconPath = "assets/icon.png";
      const plugins = await f.driver.listPlugins();
      expect(plugins.find((plugin) => plugin.id === "paseo-multi-project")).toMatchObject({
        icon: iconPath,
        status: "running",
      });
      const icon = await readFile(join(directory, iconPath));
      expect(icon.subarray(0, 8)).toEqual(Buffer.from("89504e470d0a1a0a", "hex"));
      expect(icon.subarray(12, 16).toString("ascii")).toBe("IHDR");
      expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([256, 256]);
      expect(icon.length).toBeLessThan(256 * 1024);

      const catalog = await f.rpc("catalog.read", {});
      expect(catalog).toMatchObject({
        projects: f.projects,
        providers: expect.arrayContaining([
          expect.objectContaining({ id: "codex", status: "ready" }),
        ]),
      });
    } finally {
      await f.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 60000);

test.each([
  [false, undefined],
  [true, undefined],
  [false, true],
  [true, true],
])(
  "archives a coordinator with archiveWorkers=%s, archiveEmptyWorkspaces=%s without touching unrelated agents or projects",
  async (archiveWorkers, archiveEmptyWorkspaces) => {
    const f = await fixture();
    try {
      const coordinator = await f.launch();
      const ownWorkspace = f.paseo.workspaces.ref(coordinator.workspaceId);
      const otherProject = f.request.projects[1]!;
      const otherWorkspace = await f.paseo.workspaces.create({
        source: {
          kind: "directory",
          path: otherProject.projectRootPath,
          projectId: otherProject.projectId,
        },
      });
      const config = { provider: "codex/gpt-5.4-mini" };
      const local = await ownWorkspace.agents.create({
        config,
        parent: coordinator.agentId,
        title: "Local worker",
      });
      const remote = await otherWorkspace.agents.create({
        config,
        parent: coordinator.agentId,
        title: "Other project worker",
      });
      const nested = await ownWorkspace.agents.create({
        config,
        parent: remote.id,
        title: "Nested worker",
      });
      const unrelated = await otherWorkspace.agents.create({ config, title: "Unrelated agent" });
      const input = { agentId: coordinator.agentId, archiveWorkers, archiveEmptyWorkspaces };
      await expect(
        archiveTask({ agentId: unrelated.id, archiveWorkers: true }, f.paseo),
      ).rejects.toThrow("coordinator");
      const result = await archiveTask(input, f.paseo);
      expect(result.workspaceCleanupErrors || []).toEqual([]);
      await archiveTask(input, f.paseo);
      expect((await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent.archivedAt).toEqual(
        expect.any(String),
      );
      for (const worker of [local, remote, nested]) {
        const snapshot = (await worker.refresh())!.agent;
        expect(snapshot.archivedAt).toEqual(archiveWorkers ? expect.any(String) : null);
      }
      if (!archiveWorkers) {
        for (const worker of [local, remote])
          expect((await worker.refresh())!.agent.labels["paseo.parent-agent-id"]).toBeUndefined();
        expect((await nested.refresh())!.agent.labels["paseo.parent-agent-id"]).toBe(remote.id);
      }
      expect((await unrelated.refresh())!.agent.archivedAt).toBeNull();
      if (archiveWorkers && archiveEmptyWorkspaces) expect(await ownWorkspace.refresh()).toBeNull();
      else expect(await ownWorkspace.refresh()).toMatchObject({ projectId: null });
      expect(await otherWorkspace.refresh()).not.toBeNull();
      for (const project of f.projects) await access(project.projectRootPath);
      expect((await f.paseo.projects.list()).projects).toHaveLength(f.projects.length);
      expect((await listTasks(f.paseo)).tasks).toEqual([]);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("cleans empty task Local workspaces while preserving worktrees, terminals and unrelated empty workspaces", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const project = f.request.projects[1]!;
    const source = {
      kind: "directory" as const,
      path: project.projectRootPath,
      projectId: project.projectId,
    };
    const local = await f.paseo.workspaces.create({ source });
    const occupied = await f.paseo.workspaces.create({ source });
    const unrelated = await f.paseo.workspaces.create({ source });
    const created = await (
      await f.tools(coordinator.agentId)
    ).invoke("create_workspace", {
      projectId: project.projectId,
      path: project.projectRootPath,
      isolation: "worktree",
    });
    expect(created.isError).not.toBe(true);
    const managed = f.paseo.workspaces.ref(
      (created.structuredContent as { workspaceId: string }).workspaceId,
    );
    const managedDirectory = (await managed.refresh())!.workspaceDirectory;
    const localFile = path.join(project.projectRootPath, "keep-local.txt");
    const managedFile = path.join(managedDirectory, "keep-worktree.txt");
    await writeFile(localFile, "Local changes");
    await writeFile(managedFile, "Worktree changes");
    let parent = coordinator.agentId;
    for (const workspace of [managed, local, occupied]) {
      const worker = await workspace.agents.create({
        config: { provider: "codex/gpt-5.4-mini" },
        parent,
      });
      parent = worker.id;
    }
    const terminal = await occupied.terminals.create({ command: "sleep", args: ["300"] });
    const result = await archiveTask(
      {
        agentId: coordinator.agentId,
        archiveWorkers: true,
        archiveEmptyWorkspaces: true,
      },
      f.paseo,
    );
    expect(result.workspaceCleanupErrors).toEqual([]);
    expect(await f.paseo.workspaces.ref(coordinator.workspaceId).refresh()).toBeNull();
    expect(await local.refresh()).toBeNull();
    for (const workspace of [managed, occupied, unrelated])
      expect(await workspace.refresh()).not.toBeNull();
    expect((await occupied.terminals.list()).entries.map((entry) => entry.id)).toContain(
      terminal.id,
    );
    expect(await readFile(localFile, "utf8")).toBe("Local changes");
    expect(await readFile(managedFile, "utf8")).toBe("Worktree changes");
  } finally {
    await f.close();
  }
}, 60000);

test.each([false, true])(
  "reports optional cleanup failure without failing task archival, payload error=%s",
  async (payloadError) => {
    const f = await fixture();
    try {
      const coordinator = await f.launch();
      const project = f.request.projects[0]!;
      const local = await f.paseo.workspaces.create({
        source: { kind: "directory", path: project.projectRootPath, projectId: project.projectId },
      });
      await local.agents.create({
        config: { provider: "codex/gpt-5.4-mini" },
        parent: coordinator.agentId,
      });
      const interrupted = {
        ...f.paseo,
        workspaces: {
          ...f.paseo.workspaces,
          ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
            const workspace = f.paseo.workspaces.ref(input);
            return {
              ...workspace,
              archive: async () => {
                if (workspace.id !== local.id) return workspace.archive();
                if (!payloadError) throw new Error("Connection lost");
                return {
                  requestId: "cleanup-failure",
                  workspaceId: workspace.id,
                  archivedAt: null,
                  error: "Connection lost",
                };
              },
            };
          },
        },
      };
      const input = {
        agentId: coordinator.agentId,
        archiveWorkers: true,
        archiveEmptyWorkspaces: true,
      };
      const result = await archiveTask(input, interrupted);
      expect(result.archivedAt).toEqual(expect.any(String));
      expect(result.workspaceCleanupErrors).toEqual([expect.stringContaining("Connection lost")]);
      expect(await local.refresh()).not.toBeNull();
      const retried = await archiveTask(input, f.paseo);
      expect(retried.workspaceCleanupErrors).toEqual([]);
      expect(await local.refresh()).toBeNull();
    } finally {
      await f.close();
    }
  },
  60000,
);

test("keeps the coordinator available after a partial worker archive failure, then retries", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch();
    const workspace = f.paseo.workspaces.ref(coordinator.workspaceId);
    const workers = [];
    for (const title of ["Worker one", "Worker two"])
      workers.push(
        await workspace.agents.create({
          config: { provider: "codex/gpt-5.4-mini" },
          parent: coordinator.agentId,
          title,
        }),
      );
    let archiveCalls = 0;
    // Fault injection around the real SDK: fail one operation before it reaches the daemon.
    const interrupted = {
      ...f.paseo,
      agents: {
        ...f.paseo.agents,
        ref(input: Parameters<typeof f.paseo.agents.ref>[0]) {
          const agent = f.paseo.agents.ref(input);
          return {
            ...agent,
            archive: async () => {
              if (++archiveCalls === 2) throw new Error("Connection lost");
              return agent.archive();
            },
          };
        },
      },
    };
    const input = { agentId: coordinator.agentId, archiveWorkers: true };
    await expect(archiveTask(input, interrupted)).rejects.toThrow(
      "The coordinator is kept so you can retry",
    );
    expect((await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent.archivedAt).toBeNull();
    const afterFailure = await Promise.all(
      workers.map(async (worker) => (await worker.refresh())!.agent),
    );
    expect(afterFailure.filter((agent) => agent.archivedAt)).toHaveLength(1);
    await archiveTask(input, interrupted);
    for (const id of [coordinator.agentId, ...workers.map((worker) => worker.id)])
      expect((await f.paseo.agents.ref(id).refresh())!.agent.archivedAt).toEqual(
        expect.any(String),
      );
  } finally {
    await f.close();
  }
}, 60000);

test.each([false, true])(
  "uploads and imports attachments, sends image input, and shares durable file paths with workers native=%s",
  async (native) => {
    const f = await fixture(native);
    try {
      const content = "Shared requirements: update both selected projects.\n";
      const hostPath = path.join(f.root, "requirements.md");
      await writeFile(hostPath, content);
      const text = attachmentSchema.parse(await f.rpc("attachments.import", { path: hostPath }));
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
      const image = attachmentSchema.parse(
        await f.rpc("attachments.upload", {
          fileName: "reference.png",
          mimeType: "image/png",
          data: png,
        }),
      );
      const attachments = [text, image];
      const files = await new AttachmentStore(f.attachmentDirectory).resolve(attachments);
      expect(await readFile(files[0]!.path, "utf8")).toBe(content);
      expect(await readFile(files[1]!.path)).toEqual(Buffer.from(png, "base64"));
      // A new store instance verifies files survive a plugin process reload.
      expect(
        (await new AttachmentStore(f.attachmentDirectory).resolve(attachments)).map(
          (file) => file.id,
        ),
      ).toEqual(attachments.map((file) => file.id));
      const coordinator = await f.launch({ ...f.request, attachments });
      expect(await f.launch({ ...f.request, attachments })).toEqual(coordinator);
      const prompt = await f.firstPrompt.promise;
      expect(prompt).toEqual(
        expect.arrayContaining([{ type: "image", data: png, mimeType: "image/png" }]),
      );
      const promptText =
        typeof prompt === "string"
          ? prompt
          : prompt
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("\n");
      for (const file of files) {
        expect(promptText).toContain(file.path);
        expect(promptText).toContain(file.fileName);
      }
      expect(promptText).toContain("EVERY project worker");
      expect(promptText).toContain("Include the complete attachment list");
      const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
      expect(JSON.parse(agent.labels[INPUT_LABEL]!).attachments).toEqual(attachments);
      expect(agent.labels[INPUT_LABEL]).not.toContain(png);
      const expectedFiles = files.map(({ bytes: _bytes, ...file }) => file);
      for (const project of f.request.projects) {
        const workspace = await f.paseo.workspaces.create({
          source: {
            kind: "directory",
            path: project.projectRootPath,
            projectId: project.projectId,
          },
        });
        // No attachment metadata in this prompt: the hook must still give the worker its files.
        const worker = await workspace.agents.create({
          parent: coordinator.agentId,
          config: { provider: "codex/gpt-5.4-mini" },
          title: "Attachment worker",
          prompt: "WORKER: inspect shared task context",
        });
        const tools = await f.tools(worker.id);
        expect(tools.names()).toContain(ATTACHMENTS_TOOL);
        expect((await tools.invoke(ATTACHMENTS_TOOL, {})).structuredContent).toEqual({
          attachments: expectedFiles,
        });
        expect(await readFile(expectedFiles[0]!.path, "utf8")).toBe(content);
      }
      const ordinary = await f.plainAgent();
      expect((await f.tools(ordinary.id)).names()).not.toContain(ATTACHMENTS_TOOL);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("rejects host imports above the remaining budget without leaving a stored directory", async () => {
  const f = await fixture();
  try {
    await mkdir(f.attachmentDirectory, { recursive: true });
    const hostPath = path.join(f.root, "requirements.txt");
    await writeFile(hostPath, "Task requirements");
    const before = await readdir(f.attachmentDirectory);
    await expect(f.rpc("attachments.import", { path: hostPath, maxBytes: 1 })).rejects.toThrow(
      "remaining task attachment budget",
    );
    for (const maxBytes of [0, -1, 1.5, MAX_ATTACHMENT_BYTES + 1])
      await expect(f.rpc("attachments.import", { path: hostPath, maxBytes })).rejects.toThrow();
    expect(await readdir(f.attachmentDirectory)).toEqual(before);
    const imported = attachmentSchema.parse(
      await f.rpc("attachments.import", { path: hostPath, maxBytes: 17 }),
    );
    expect(imported.size).toBe(17);
    expect(await readdir(f.attachmentDirectory)).toEqual([imported.id]);
  } finally {
    await f.close();
  }
}, 60000);

test("rejects bad or missing attachments before starting an agent", async () => {
  const f = await fixture();
  try {
    await expect(
      f.rpc("attachments.upload", {
        fileName: "../escape.txt",
        mimeType: "text/plain",
        data: "eA==",
      }),
    ).rejects.toThrow();
    await expect(
      f.rpc("attachments.upload", { fileName: "bad.txt", mimeType: "text/plain", data: "!!!" }),
    ).rejects.toThrow("Invalid attachment encoding");
    await expect(f.rpc("attachments.import", { path: f.root })).rejects.toThrow("Choose a file");
    const large = path.join(f.root, "large.txt");
    await writeFile(large, Buffer.alloc(MAX_ATTACHMENT_BYTES + 1));
    await expect(f.rpc("attachments.import", { path: large })).rejects.toThrow("5 MiB");
    // Bypass the fixture's client-side launch parser to verify the server's total limit.
    await expect(
      f.rpc(validateLaunchRpc.name, {
        ...f.request,
        attachments: Array.from({ length: 5 }, (_, index) => ({
          id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
          fileName: `reference-${index}.txt`,
          mimeType: "text/plain",
          size: index < 4 ? MAX_ATTACHMENT_BYTES : 1,
        })),
      }),
    ).rejects.toThrow("Attachments must total 20 MiB or less");
    const file = attachmentSchema.parse(
      await f.rpc("attachments.upload", {
        fileName: "requirements.txt",
        mimeType: "text/plain",
        data: "eA==",
      }),
    );
    await expect(
      f.launch({ ...f.request, attachments: [{ ...file, fileName: "changed.txt" }] }),
    ).rejects.toThrow("Cannot read attachment");
    await expect(
      f.launch({
        ...f.request,
        attachments: [{ ...file, id: "2512d7de-1da4-4b5c-8477-d778a0ee84ce" }],
      }),
    ).rejects.toThrow("Cannot read attachment");
    expect((await f.paseo.agents.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);
