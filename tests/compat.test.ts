import { expect, test } from "vitest";
import { fixture, TASK_LABEL, PLUGIN_LABEL, PASEO_VERSION, deferred } from "./fixture";
import {
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  tasksRpc,
  archiveRpc,
  attachmentSchema,
  INPUT_LABEL,
  MAX_ATTACHMENT_BYTES,
  NO_PROJECT,
  launchRpc,
  launchSchema,
  prepareRpc,
  type TaskLaunch,
  type TaskLaunchResult,
} from "../shared/contracts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { AttachmentStore } from "../server/attachments";
import { access, writeFile, readFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { archiveTask } from "../server/archive";
import { launchTask } from "../server/tasks";
import { createTaskForm } from "../client/form";
import { sortProjects } from "../shared/projects";
import { buildOrchestrationPrompt } from "../shared/prompt";
import { archiveEmptyWorkspaces } from "../server/workspace-cleanup";
import type { CreationSnapshot } from "@getpaseo/protocol/messages";

const TEST_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

function readyForm(request: TaskLaunch, task: string) {
  const form = createTaskForm();
  form.setTask(task);
  for (const project of request.projects) form.toggleProject(project);
  form.setConfig(request.config);
  form.setSavedCoordinatorProject(null);
  return form;
}

test.each([null, NO_PROJECT] as const)(
  "replays a lost definite startup failure after cleanup, then retries with a fresh identity (%s)",
  async (placement) => {
    const f = await fixture();
    try {
      f.sessionFailures.remaining = 1;
      const form = readyForm(f.request, "FAIL_COORDINATOR_START");
      form.setSavedCoordinatorProject(placement);
      const requests: TaskLaunch[] = [];
      const replies: TaskLaunchResult[] = [];
      const client = {
        prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
        launch: async (input: TaskLaunch) => {
          requests.push(input);
          const reply = launchRpc.output.parse(await f.rpc(launchRpc.name, input));
          replies.push(reply);
          if (replies.length === 1) throw new Error("Response lost");
          return reply;
        },
      };
      expect(await form.submit(client)).toBeNull();
      expect(form.getState().error).toBe("Response lost");
      const failed = replies[0]!;
      expect(failed).toMatchObject({
        retryWithNewIdentity: true,
        error: expect.stringContaining("Test provider rejected coordinator startup"),
      });
      expect(await f.paseo.workspaces.ref(failed.workspaceId).refresh()).toBeNull();
      expect(
        (
          await f.paseo.agents.list({
            filter: { includeArchived: true, includeInternal: true },
            includeBackground: true,
          })
        ).entries,
      ).toEqual([]);
      await access(path.join(f.request.projects[0]!.projectRootPath, ".git"));
      expect(await form.submit(client)).toBeNull();
      expect(requests[1]).toEqual(requests[0]);
      expect(replies[1]).toMatchObject({
        retryWithNewIdentity: true,
        workspaceId: failed.workspaceId,
      });
      expect(await f.paseo.workspaces.ref(failed.workspaceId).refresh()).toBeNull();
      const retried = await form.submit(client);
      expect(retried).not.toBeNull();
      expect(requests[2]!.id).not.toBe(requests[0]!.id);
      expect(retried!.workspaceId).not.toBe(failed.workspaceId);
      expect(await f.paseo.workspaces.ref(retried!.workspaceId).refresh()).not.toBeNull();
      expect((await f.tools(retried!.agentId)).names()).toContain(DISCOVERY_TOOL);
    } finally {
      await f.close();
    }
  },
  60000,
);

test.each([
  ["completed", undefined],
  ["missing", undefined],
  ["outcome unknown", undefined],
  ["completed", NO_PROJECT],
  ["missing", NO_PROJECT],
  ["outcome unknown", NO_PROJECT],
] as const)(
  "keeps context and identity after an ambiguous coordinator response, progress=%s placement=%s",
  async (progress, coordinatorProject) => {
    const f = await fixture();
    try {
      const request = { ...f.request, coordinatorProject };
      let workspaceId: string | undefined;
      async function loseResponse(
        run: (observe: (snapshot: CreationSnapshot) => void) => Promise<unknown>,
        onEvent?: (snapshot: CreationSnapshot) => void,
      ): Promise<never> {
        let creation: CreationSnapshot | undefined;
        await run((snapshot) => {
          creation = snapshot;
          if (progress === "completed") onEvent?.(snapshot);
        });
        // Fault injection at the public SDK boundary, without altering daemon state.
        if (progress === "outcome unknown")
          onEvent?.({
            ...creation!,
            phase: "failed",
            failedStage: "agent",
            outcomeUnknown: true,
            agent: undefined,
            error: "Outcome unknown",
          });
        throw new Error("Response lost after coordinator creation");
      }
      const interrupted = {
        ...f.paseo,
        workspaces: {
          ...f.paseo.workspaces,
          async create(input: Parameters<typeof f.paseo.workspaces.create>[0]) {
            if (input.source.kind === "managed_directory") {
              return loseResponse(async (onEvent) => {
                workspaceId = (await f.paseo.workspaces.create({ ...input, onEvent })).id;
              }, input.onEvent);
            }
            const workspace = await f.paseo.workspaces.create(input);
            workspaceId = workspace.id;
            return {
              ...workspace,
              agents: {
                async create(input: Parameters<typeof workspace.agents.create>[0]) {
                  return loseResponse(
                    (onEvent) => workspace.agents.create({ ...input, onEvent }),
                    input.onEvent,
                  );
                },
              },
            };
          },
        },
      };
      await expect(
        launchTask(request, interrupted, new AttachmentStore(f.attachmentDirectory)),
      ).rejects.toThrow("Response lost");
      expect(await f.paseo.workspaces.ref(workspaceId!).refresh()).not.toBeNull();
      const retried = await f.launch(request);
      expect(retried.workspaceId).toBe(workspaceId);
      expect((await f.paseo.agents.list()).entries.map((entry) => entry.agent.id)).toEqual([
        retried.agentId,
      ]);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("requires no agents of any kind when cleaning failed-launch context", async () => {
  const f = await fixture();
  try {
    const workspace = await f.paseo.workspaces.create({
      source: { kind: "directory", path: f.request.projects[0]!.projectRootPath },
    });
    const agent = await workspace.agents.create({ config: { provider: "codex/gpt-5.4-mini" } });
    await agent.archive();
    expect(
      await archiveEmptyWorkspaces(new Set([workspace.id]), f.paseo, { requireNoAgents: true }),
    ).toEqual([]);
    expect(await workspace.refresh()).not.toBeNull();
  } finally {
    await f.close();
  }
}, 60000);

test("keeps a failed No project workspace containing an archived agent", async () => {
  const f = await fixture();
  try {
    const request: TaskLaunch = {
      ...f.request,
      coordinatorProject: NO_PROJECT,
      task: "FAIL_COORDINATOR_START",
    };
    const unrelated = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
    f.sessionFailures.remaining = 1;
    let workspaceId: string | undefined;
    let archivedAgentId: string | undefined;
    const paseo = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        async create(input: Parameters<typeof f.paseo.workspaces.create>[0]) {
          try {
            return await f.paseo.workspaces.create({
              ...input,
              onEvent: (snapshot) => {
                workspaceId = snapshot.workspace?.id;
                input.onEvent?.(snapshot);
              },
            });
          } catch (error) {
            // Model another user archiving an agent before failed-launch cleanup checks occupancy.
            const workspace = f.paseo.workspaces.ref(workspaceId!);
            const archived = await workspace.agents.create({
              config: { provider: "codex/gpt-5.4-mini" },
            });
            await archived.archive();
            archivedAgentId = archived.id;
            throw error;
          }
        },
      },
    };
    const failure = await launchTask(request, paseo, new AttachmentStore(f.attachmentDirectory));
    expect(failure).toMatchObject({ workspaceId, retryWithNewIdentity: true });
    expect(await f.paseo.workspaces.ref(workspaceId!).refresh()).not.toBeNull();
    expect(await unrelated.refresh()).not.toBeNull();
    expect((await f.paseo.agents.ref(archivedAgentId!).refresh())?.agent.archivedAt).toEqual(
      expect.any(String),
    );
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
      const coordinator = await f.launch();
      expect(await f.launch()).toEqual(coordinator);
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
      const [initialDispatch] = promptText.split("\n\nFollow-up requests in this coordinator chat");
      expect(initialDispatch).not.toMatch(/\b(?:notifyOnFinish|subscribe)\b/);
      const children = [];
      for (const [index, project] of f.request.projects.entries()) {
        const workspace = await tools.invoke("create_workspace", {
          projectId: project.projectId,
          path: project.projectRootPath,
          isolation: index === 0 ? "local" : "worktree",
        });
        expect(workspace.isError).not.toBe(true);
        const workspaceId = (workspace.structuredContent as { workspaceId: string }).workspaceId;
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
      const coordinatorHandle = f.paseo.agents.ref(coordinator.agentId);
      await coordinatorHandle.waitForFinish(10000);
      const workerId = children[1]!;
      const worker = f.paseo.agents.ref(workerId);
      const before = (await worker.refresh())!.agent;
      const branch = () =>
        execFileSync("git", ["-C", before.cwd, "branch", "--show-current"], {
          encoding: "utf8",
        }).trim();
      const initialBranch = branch();
      const { received, unsubscribe } = observeNextNotification(f, coordinator.agentId);
      try {
        const prompt = "Follow up by checking the parser tests";
        const sent = await tools.invoke("send_agent_prompt", {
          agentId: workerId,
          prompt,
          activeTurnBehavior: "queue",
        });
        expect(sent.structuredContent).toMatchObject({ success: true, subscribed: true });
        const updates = await deadline(received, "follow-up completion notification");
        expect(f.prompts.some((input) => JSON.stringify(input).includes(prompt))).toBe(true);
        expect(updates).toHaveLength(1);
        expect(updates[0]).toContain(`source-agent-id="${workerId}"`);
        expect((await worker.refresh())!.agent).toMatchObject({
          id: workerId,
          workspaceId: before.workspaceId,
          cwd: before.cwd,
        });
        expect(branch()).toBe(initialBranch);
      } finally {
        unsubscribe();
      }
      const list = tasksRpc.output.parse(await f.rpc(tasksRpc.name, {}));
      expect(list.tasks.filter((t) => t.id === coordinator.agentId)).toEqual([
        expect.objectContaining({
          workers: expect.arrayContaining(children.map((id) => expect.objectContaining({ id }))),
        }),
      ]);
      expect(list.tasks.find((t) => t.id === coordinator.agentId)?.workers).toHaveLength(2);
      const all = await f.paseo.agents.list();
      expect(all.entries.filter((e) => e.agent.labels[TASK_LABEL] === "true")).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  60000,
);

function observeNextNotification(f: Awaited<ReturnType<typeof fixture>>, coordinatorId: string) {
  const previousCount = f.notifications.length;
  const delivered = deferred<string[]>();
  const unsubscribe = f.daemon.daemon.agentManager.subscribe(
    (event) => {
      if (
        event.type === "agent_state" &&
        event.agent.id === coordinatorId &&
        event.agent.lifecycle === "idle" &&
        f.notifications.length > previousCount
      )
        delivered.resolve(f.notifications.slice(previousCount));
    },
    { replayState: false },
  );
  return { received: delivered.promise, unsubscribe };
}

test.each(["running", "archived"] as const)(
  "completes a follow-up to a %s worker",
  async (state) => {
    const f = await fixture(true);
    try {
      const coordinator = await f.launch();
      const tools = await f.tools(coordinator.agentId);
      f.coordinator.resolve();
      f.releaseSteer.resolve();
      await f.paseo.agents.ref(coordinator.agentId).waitForFinish(10000);
      const created = await tools.invoke("create_agent", {
        workspaceId: coordinator.workspaceId,
        provider: "codex/gpt-5.4-mini",
        title: "Parser investigation",
        initialPrompt: `${state === "running" ? "WORKER\n" : ""}Respond with exactly: INITIAL_RESULT`,
      });
      expect(created.isError).not.toBe(true);
      const { agentId } = created.structuredContent as { agentId: string };
      const worker = f.paseo.agents.ref(agentId);
      if (state === "archived") {
        await deadline(f.firstSteer.promise, "initial completion notification");
        await f.paseo.agents.ref(coordinator.agentId).waitForFinish(10000);
        await worker.archive();
        expect((await worker.refresh())?.agent.archivedAt).toEqual(expect.any(String));
      } else {
        await f.daemon.daemon.agentManager.waitForAgentRunStart(agentId);
      }

      const { received, unsubscribe } = observeNextNotification(f, coordinator.agentId);
      try {
        const sent = await tools.invoke("send_agent_prompt", {
          agentId,
          prompt: `${state === "archived" ? "WORKER\n" : ""}Respond with exactly: FOLLOW_UP_RESULT`,
          ...(state === "running" ? { activeTurnBehavior: "queue" } : {}),
        });
        expect(sent.structuredContent).toMatchObject({
          success: true,
          subscribed: state === "running",
        });
        if (state === "archived") {
          expect((await worker.refresh())?.agent.archivedAt).toBeNull();
          const subscription = await tools.invoke("subscribe_agent", { agentId });
          expect(subscription.structuredContent).toMatchObject({
            subscription: { agentId },
            targetStatus: "running",
          });
        } else {
          expect(sent.structuredContent).toMatchObject({
            status: "running",
            deliveryStatus: "queued",
          });
        }
        f.workers.resolve();

        const updates = await deadline(received, "follow-up completion");
        expect(updates).toHaveLength(1);
        expect(updates[0]).toContain(`source-agent-id="${agentId}"`);
        expect(updates[0]).toContain("FOLLOW_UP_RESULT");
        expect(updates[0]).not.toContain("INITIAL_RESULT");
        const status = await tools.invoke("get_agent_status", { agentId });
        expect(status.structuredContent).toMatchObject({
          status: "idle",
          snapshot: { id: agentId, workspaceId: coordinator.workspaceId },
        });
        const history = await tools.invoke("get_agent_activity", { agentId });
        expect(history.structuredContent).toMatchObject({ agentId });
        const { content } = history.structuredContent as { content: string };
        expect(content).toMatch(/^INITIAL_RESULT$/m);
        expect(content).toMatch(/^FOLLOW_UP_RESULT$/m);
      } finally {
        unsubscribe();
      }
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

test("starts the coordinator in a non-Git project that is not a worker target", async () => {
  // This provider offers options per directory, which shows where the server checks them.
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    const notes = f.projects.find((p) => p.projectKind !== "git")!;
    const input: TaskLaunch = {
      ...f.request,
      isolation: "worktree",
      coordinatorProject: notes,
    };
    const coordinator = await f.launch(input);
    expect(await f.launch(input)).toEqual(coordinator);
    const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
    expect(agent.cwd).toBe(notes.projectRootPath);
    expect(JSON.parse(agent.labels[INPUT_LABEL]!)).toEqual(input);
    const workspace = (await f.paseo.workspaces.ref(coordinator.workspaceId).refresh())!;
    expect(workspace.projectId).toBe(notes.projectId);
    expect(workspace.project?.checkout.isPaseoOwnedWorktree).toBe(false);
    const prompt = JSON.stringify(await deadline(f.firstPrompt.promise, "coordinator prompt"));
    for (const project of f.request.projects) expect(prompt).toContain(project.projectRootPath);
    expect(prompt).not.toContain(notes.projectRootPath);
    expect(prompt).not.toContain(notes.projectId);

    // The coordinator can dispatch from there: a Git target still gets its worktree.
    const target = f.request.projects[0]!;
    const tools = await f.tools(coordinator.agentId);
    const created = await tools.invoke("create_workspace", {
      projectId: target.projectId,
      path: target.projectRootPath,
      isolation: "worktree",
    });
    expect(created.isError).not.toBe(true);

    const cleanup = archiveRpc.output.parse(
      await f.rpc("tasks.archive", {
        agentId: coordinator.agentId,
        archiveWorkers: true,
        archiveEmptyWorkspaces: true,
      }),
    );
    expect(cleanup.workspaceCleanupErrors || []).toEqual([]);
    await access(notes.projectRootPath);
    expect((await f.paseo.projects.list()).projects).toHaveLength(f.projects.length);
  } finally {
    await f.close();
  }
}, 60000);

test("starts worktrees from the current local branch, including unpushed commits", async () => {
  const f = await fixture();
  try {
    const [target, detached] = f.request.projects;
    const extra = path.join(path.dirname(target!.projectRootPath), "unrelated");
    execFileSync("git", ["init", "-b", "private-name", extra]);
    await f.driver.addProject(extra);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
        { encoding: "utf8" },
      ).trim();
    const root = target!.projectRootPath;
    // The remote copies of both branches lack the local commit.
    git(root, "remote", "add", "origin", path.join(root, "missing-remote"));
    git(root, "update-ref", "refs/remotes/origin/main", "main");
    git(root, "update-ref", "refs/remotes/origin/feature/base", "main");
    git(root, "checkout", "-b", "feature/base");
    git(root, "commit", "--allow-empty", "-m", "Unpushed");
    const unpushed = git(root, "rev-parse", "HEAD");
    expect(unpushed).not.toBe(git(root, "rev-parse", "main"));
    git(detached!.projectRootPath, "checkout", "--detach");

    const input: TaskLaunch = { ...f.request, isolation: "worktree", worktreeBase: "current" };
    const coordinator = await f.launch(input);
    const prompt = JSON.stringify(await deadline(f.firstPrompt.promise, "coordinator prompt"));
    expect(prompt).toContain("Pass baseBranch set to that project's currentBranchRef");
    expect(prompt).toContain("Set branchName");
    expect(prompt).not.toContain("default branch-off policy");
    // Switching branches must not turn an unchanged retry into a different request.
    git(root, "checkout", "main");
    expect(await f.launch(input)).toEqual(coordinator);
    git(root, "checkout", "feature/base");

    const tools = await f.tools(coordinator.agentId);
    async function discover(agentId: string) {
      const result = await (await f.tools(agentId)).invoke(DISCOVERY_TOOL, {});
      return (
        result.structuredContent as {
          projects: {
            path: string;
            currentBranchRef?: string | null;
            currentBranchError?: string;
          }[];
        }
      ).projects;
    }
    const projects = await discover(coordinator.agentId);
    const found = (directory: string) => projects.find((p) => p.path === directory)!;
    expect(found(detached!.projectRootPath)).toMatchObject({
      currentBranchRef: null,
      currentBranchError: "No branch is checked out (detached HEAD).",
    });
    const baseBranch = found(root).currentBranchRef;
    expect(baseBranch).toBe("refs/heads/feature/base");
    // Branch names reach the provider only for selected targets of a Current branch task.
    expect(found(extra)).not.toHaveProperty("currentBranchRef");
    expect(JSON.stringify(projects)).not.toContain("private-name");
    const other = await f.launch({
      ...f.request,
      id: "5b0c1f1e-6a53-4d0b-9a49-0f6f6c2f7d11",
      isolation: "worktree",
    });
    expect(JSON.stringify(await discover(other.agentId))).not.toContain("currentBranch");
    async function createWorktree(options: { baseBranch?: string | null; branchName?: string }) {
      const created = await tools.invoke("create_workspace", {
        projectId: target!.projectId,
        path: root,
        isolation: "worktree",
        title: "Update the selected projects",
        ...options,
      });
      expect(created.isError).not.toBe(true);
      const { workspaceId } = created.structuredContent as { workspaceId: string };
      const workspace = (await f.paseo.workspaces.ref(workspaceId).refresh())!;
      return workspace.workspaceDirectory;
    }
    const first = await createWorktree({
      baseBranch,
      branchName: "update-projects-ec36defca468-1",
    });
    expect(git(first, "rev-parse", "HEAD")).toBe(unpushed);
    git(first, "commit", "--allow-empty", "-m", "Worker changes");
    const followUp = await createWorktree({
      baseBranch,
      branchName: "update-projects-ec36defca468-1-2",
    });
    expect(git(followUp, "rev-parse", "HEAD")).toBe(unpushed);
    expect(git(await createWorktree({}), "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "main"));
  } finally {
    await f.close();
  }
}, 60000);

test("names worker worktrees and starts setup retries and repeated tasks from the default base", async () => {
  const f = await fixture(true);
  try {
    const task = "Fix login redirects";
    const input: TaskLaunch = { ...f.request, task, isolation: "worktree" };
    const [target] = input.projects;
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
        { encoding: "utf8" },
      ).trim();
    const base = git(target!.projectRootPath, "rev-parse", "HEAD");
    const first = await f.launch(input);
    const prompt = JSON.stringify(await deadline(f.firstPrompt.promise, "coordinator prompt"));
    expect(prompt).toContain("set title to a short summary");
    expect(prompt).toContain("Set branchName");
    expect(prompt).toContain("-ec36defca468-1");
    expect(prompt).toContain("-ec36defca468-2");
    expect(prompt).toContain("For every additional create_workspace call for the same target");
    expect(prompt).toContain("-2 for the second call, -3 for the third");
    expect(prompt).toContain("including calls that returned an error");
    expect(prompt).toContain("keep counting across follow-up requests");
    expect(prompt).toContain("Paseo gives an existing branch precedence over the selected base");
    expect(await f.launch(input)).toEqual(first);
    const second = await f.launch({ ...input, id: "5b0c1f1e-6a53-4d0b-9a49-0f6f6c2f7d11" });
    const paths = [];
    for (const [run, branchName] of [
      [first, "fix-login-redirects-ec36defca468-1"],
      [first, "fix-login-redirects-ec36defca468-1-2"],
      [second, "fix-login-redirects-0f6f6c2f7d11-1"],
    ] as const) {
      const tools = await f.tools(run.agentId);
      const created = await tools.invoke("create_workspace", {
        projectId: target!.projectId,
        path: target!.projectRootPath,
        isolation: "worktree",
        title: task,
        branchName,
      });
      expect(created.isError).not.toBe(true);
      const { workspaceId } = created.structuredContent as { workspaceId: string };
      const child = await tools.invoke("create_agent", {
        workspaceId,
        provider: "codex/gpt-5.4-mini",
        settings: { modeId: "bypassPermissions" },
        title: task,
        initialPrompt: task,
      });
      expect(child.isError).not.toBe(true);
      const { agentId } = child.structuredContent as { agentId: string };
      await f.paseo.agents.ref(agentId).waitForFinish(10000);
      const workspace = (await f.paseo.workspaces.ref(workspaceId).refresh())!;
      expect(workspace.title).toBe(task);
      expect(git(workspace.workspaceDirectory, "branch", "--show-current")).toBe(branchName);
      expect(git(workspace.workspaceDirectory, "rev-parse", "HEAD")).toBe(base);
      git(workspace.workspaceDirectory, "commit", "--allow-empty", "-m", "Worker changes");
      paths.push(workspace.workspaceDirectory);
    }
    expect(new Set(paths).size).toBe(3);
  } finally {
    await f.close();
  }
}, 60000);

test("resumes a Worktree launch created before worker workspace naming", async () => {
  const f = await fixture();
  try {
    const input = launchSchema.parse({
      ...f.request,
      isolation: "worktree",
      worktreeBase: "current",
      task: "Update the selected projects",
    });
    const target = input.projects[0]!;
    // Recorded from v0.5.0. Only the test daemon's registered project IDs and paths vary.
    const prompt = readFileSync(
      new URL("./fixtures/worktree-coordinator-v0.5.0.txt", import.meta.url),
      "utf8",
    )
      .trimEnd()
      .replace("{{SELECTED_TARGETS}}", () =>
        JSON.stringify(
          input.projects.map((project) => ({
            projectId: project.projectId,
            name: project.projectCustomName || project.projectDisplayName,
            rootPath: project.projectRootPath,
            kind: project.projectKind,
          })),
          null,
          2,
        ),
      );
    const workspace = await f.paseo.workspaces.create({
      source: { kind: "directory", path: target.projectRootPath, projectId: target.projectId },
      title: input.task,
      idempotencyKey: `multi-project:${input.id}:context`,
    });
    const coordinator = await workspace.agents.create({
      config: { ...input.config, provider: "codex/gpt-5.4-mini" },
      title: input.task,
      attachments: [],
      images: [],
      idempotencyKey: `multi-project:${input.id}:coordinator`,
      labels: {
        [TASK_LABEL]: "true",
        [PLUGIN_LABEL]: "true",
        [INPUT_LABEL]: JSON.stringify(input),
      },
      prompt,
    });
    expect(await f.launch(input)).toEqual({ agentId: coordinator.id, workspaceId: workspace.id });
    expect((await f.paseo.agents.list()).entries.map(({ agent }) => agent.id)).toEqual([
      coordinator.id,
    ]);
  } finally {
    await f.close();
  }
}, 60000);

test.each(["local", "worktree", NO_PROJECT] as const)(
  "replays a %s launch created before follow-up instructions",
  async (placement) => {
    const f = await fixture();
    try {
      const input = launchSchema.parse({
        ...f.request,
        isolation: placement === "worktree" ? "worktree" : "local",
        coordinatorProject: placement === NO_PROJECT ? NO_PROJECT : undefined,
      });
      const prompt = buildOrchestrationPrompt({
        ...input,
        agent: input.config,
        attachments: [],
        runId: input.id,
        legacyDispatch: true,
      });
      const agent = {
        config: { ...input.config, provider: "codex/gpt-5.4-mini" },
        title: input.task,
        labels: {
          [TASK_LABEL]: "true",
          [PLUGIN_LABEL]: "true",
          [INPUT_LABEL]: JSON.stringify(input),
        },
      };
      const workspaceOptions = {
        title: input.task,
        idempotencyKey: `multi-project:${input.id}:context`,
      };
      const target = input.projects[0]!;
      const workspace =
        placement === NO_PROJECT
          ? await f.paseo.workspaces.create({
              ...workspaceOptions,
              source: { kind: "managed_directory" },
              agent: { ...agent, cwd: "", agentId: input.id },
            })
          : await f.paseo.workspaces.create({
              ...workspaceOptions,
              source: {
                kind: "directory",
                path: target.projectRootPath,
                projectId: target.projectId,
              },
            });
      const coordinator =
        placement === NO_PROJECT
          ? f.paseo.agents.ref(input.id)
          : await workspace.agents.create({
              ...agent,
              idempotencyKey: `multi-project:${input.id}:coordinator`,
              prompt,
              attachments: [],
              images: [],
            });
      if (placement === NO_PROJECT)
        await coordinator.send(prompt, { messageId: input.id, attachments: [], images: [] });
      await deadline(f.firstPrompt.promise, "original coordinator prompt");
      expect(await f.launch(input)).toEqual({ agentId: coordinator.id, workspaceId: workspace.id });
      expect(f.prompts).toHaveLength(1);
      expect((await f.paseo.agents.list()).entries.map(({ agent }) => agent.id)).toEqual([
        coordinator.id,
      ]);
    } finally {
      await f.close();
    }
  },
  60000,
);

test("checks provider options in the coordinator project instead of the first target", async () => {
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    const alpha = f.projects.find((p) => path.basename(p.projectRootPath) === "alpha")!;
    const beta = f.projects.find((p) => path.basename(p.projectRootPath) === "beta")!;
    // Only alpha offers this option.
    const config = { ...f.request.config, featureValues: { project_feature: true } };
    await expect(
      f.launch({ ...f.request, config, projects: [alpha], coordinatorProject: beta }),
    ).rejects.toThrow();
    expect(f.rejectedOptions).toContain("project_feature");
    expect((await f.paseo.agents.list()).entries).toEqual([]);
    const coordinator = await f.launch({
      ...f.request,
      config,
      projects: [beta],
      coordinatorProject: alpha,
    });
    const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
    expect(agent.cwd).toBe(alpha.projectRootPath);
  } finally {
    await f.close();
  }
}, 60000);

test("starts the coordinator in the first selected project when no project is configured", async () => {
  const f = await fixture();
  try {
    const projects = [...f.request.projects].reverse();
    const coordinator = await f.launch({ ...f.request, projects });
    const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
    expect(agent.cwd).toBe(projects[0]!.projectRootPath);
    expect(JSON.parse(agent.labels[INPUT_LABEL]!)).not.toHaveProperty("coordinatorProject");
  } finally {
    await f.close();
  }
}, 60000);

test("refuses a removed or changed coordinator project without creating anything", async () => {
  const f = await fixture();
  try {
    const notes = f.projects.find((p) => p.projectKind !== "git")!;
    await expect(
      f.launch({
        ...f.request,
        coordinatorProject: { ...notes, projectRootPath: "/changed" },
      }),
    ).rejects.toThrow(/Coordinator project .* changed/);
    await f.driver.removeProject(notes.projectId);
    await expect(f.launch({ ...f.request, coordinatorProject: notes })).rejects.toThrow(
      /Coordinator project .* is no longer registered/,
    );
    expect((await f.paseo.agents.list()).entries).toEqual([]);
    expect((await f.paseo.workspaces.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);

test("creates one coordinator when the setting loads between a lost response and its retry", async () => {
  const f = await fixture();
  try {
    const notes = f.projects.find((p) => p.projectKind !== "git")!;
    const form = readyForm(f.request, "Retry with a late setting");
    const created: string[] = [];
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: async (input: TaskLaunch) => {
        const result = await f.launch(input);
        created.push(result.agentId);
        if (created.length === 1) throw new Error("Response lost");
        return result;
      },
    };
    expect(await form.submit(client)).toBeNull();
    form.setSavedCoordinatorProject(notes);
    const retried = await form.submit(client);
    expect(retried!.agentId).toBe(created[0]);
    const agents = (await f.paseo.agents.list()).entries;
    expect(agents.map(({ agent }) => agent.cwd)).toEqual([f.request.projects[0]!.projectRootPath]);
    const next = await form.submit(client);
    expect(next!.agentId).not.toBe(created[0]);
    expect((await f.paseo.agents.ref(next!.agentId).refresh())!.agent.cwd).toBe(
      notes.projectRootPath,
    );
  } finally {
    await f.close();
  }
}, 60000);

test("keeps the No project choice on retry and gives the next task its own workspace", async () => {
  const f = await fixture();
  try {
    const form = readyForm(f.request, "Projectless coordinator");
    form.setIsolation("worktree");
    form.setSavedCoordinatorProject(NO_PROJECT);
    const requests: TaskLaunch[] = [];
    const client = {
      prepare: async () => prepareRpc.output.parse(await f.rpc(prepareRpc.name, {})),
      launch: async (input: TaskLaunch) => {
        requests.push(input);
        const reply = await f.launch(input);
        if (requests.length === 1) throw new Error("Response lost");
        return reply;
      },
    };
    expect(await form.submit(client)).toBeNull();
    form.setSavedCoordinatorProject(f.request.projects[0]!);
    expect(form.getState()).toMatchObject({
      coordinatorProject: NO_PROJECT,
      coordinatorSettingChanged: true,
    });
    const coordinator = (await form.submit(client))!;
    expect(requests[1]).toEqual(requests[0]);
    const workspace = (await f.paseo.workspaces.ref(coordinator.workspaceId).refresh())!;
    expect(workspace).toMatchObject({
      projectId: null,
      workspaceKind: "directory",
      workspaceDirectory: expect.any(String),
    });
    expect(path.relative(f.daemon.paseoHome, workspace.workspaceDirectory)).toMatch(
      /^workspaces[/\\]/,
    );
    await access(workspace.workspaceDirectory);
    const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
    expect(agent.cwd).toBe(workspace.workspaceDirectory);
    expect(agent.workspaceId).toBe(workspace.id);
    expect((await f.paseo.agents.list()).entries.map(({ agent }) => agent.id)).toEqual([
      coordinator.agentId,
    ]);

    const target = f.request.projects[0]!;
    const tools = await f.tools(coordinator.agentId);
    const provisioned = await tools.invoke("create_workspace", {
      projectId: target.projectId,
      path: target.projectRootPath,
      isolation: "worktree",
    });
    expect(provisioned.isError).not.toBe(true);
    const { workspaceId: workerWorkspaceId } = provisioned.structuredContent as {
      workspaceId: string;
    };
    const workerWorkspace = await f.paseo.workspaces.ref(workerWorkspaceId).refresh();
    expect(workerWorkspace).toMatchObject({
      projectId: target.projectId,
      project: { checkout: { isPaseoOwnedWorktree: true } },
    });

    form.setSavedCoordinatorProject(NO_PROJECT);
    const next = (await form.submit(client))!;
    expect(next.workspaceId).not.toBe(workspace.id);
    const nextWorkspace = await f.paseo.workspaces.ref(next.workspaceId).refresh();
    expect(nextWorkspace?.projectId).toBeNull();
    expect(nextWorkspace?.workspaceDirectory).not.toBe(workspace.workspaceDirectory);
    const archive = async (agentId: string, archiveEmptyWorkspaces: boolean) =>
      archiveRpc.output.parse(
        await f.rpc(archiveRpc.name, { agentId, archiveWorkers: true, archiveEmptyWorkspaces }),
      );
    // Off: the task is archived and its managed directory stays.
    await archive(coordinator.agentId, false);
    expect(await f.paseo.workspaces.ref(workspace.id).refresh()).not.toBeNull();

    // On: a directory with files stays, and the reason is reported.
    const file = path.join(workspace.workspaceDirectory, "notes.md");
    await writeFile(file, "Keep me");
    expect((await archive(coordinator.agentId, true)).workspaceCleanupErrors).toEqual([
      expect.stringContaining("its folder contains files"),
    ]);
    expect(await f.paseo.workspaces.ref(workspace.id).refresh()).not.toBeNull();
    expect(await readFile(file, "utf8")).toBe("Keep me");

    // On: an empty one is archived without touching other No project workspaces.
    const unrelated = await f.paseo.workspaces.create({ source: { kind: "managed_directory" } });
    // A worker in the managed worktree makes that worktree a cleanup candidate.
    const worker = await f.paseo.workspaces.ref(workerWorkspaceId).agents.create({
      config: { provider: "codex/gpt-5.4-mini" },
      parent: next.agentId,
    });
    expect((await archive(next.agentId, true)).workspaceCleanupErrors).toEqual([]);
    expect((await worker.refresh())!.agent.archivedAt).toEqual(expect.any(String));
    expect(await f.paseo.workspaces.ref(next.workspaceId).refresh()).toBeNull();
    await expect(access(nextWorkspace!.workspaceDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await unrelated.refresh()).not.toBeNull();
    expect(await f.paseo.workspaces.ref(workspace.id).refresh()).not.toBeNull();
    expect(await f.paseo.workspaces.ref(workerWorkspaceId).refresh()).not.toBeNull();
    await access(workerWorkspace!.workspaceDirectory);
  } finally {
    await f.close();
  }
}, 60000);

test("reports a No project folder that Paseo leaves behind after archival", async () => {
  const f = await fixture();
  try {
    const coordinator = await f.launch({ ...f.request, coordinatorProject: NO_PROJECT });
    const directory = (await f.paseo.workspaces.ref(coordinator.workspaceId).refresh())!
      .workspaceDirectory;
    const file = path.join(directory, "late.txt");
    // Write a file between the plugin's check and the real daemon archival.
    const paseo = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
          const workspace = f.paseo.workspaces.ref(input);
          return {
            ...workspace,
            archive: async () => {
              await writeFile(file, "Late change");
              return workspace.archive();
            },
          };
        },
      },
    };
    const result = await archiveTask(
      { agentId: coordinator.agentId, archiveWorkers: true, archiveEmptyWorkspaces: true },
      paseo,
    );
    expect(result.archivedAt).toEqual(expect.any(String));
    expect(result.workspaceCleanupErrors).toEqual([
      expect.stringContaining(`its folder remains at ${directory}`),
    ]);
    expect(await f.paseo.workspaces.ref(coordinator.workspaceId).refresh()).toBeNull();
    expect(await readFile(file, "utf8")).toBe("Late change");
  } finally {
    await f.close();
  }
}, 60000);

test("names the coordinator and its workspace after the first line of the task", async () => {
  const f = await fixture();
  try {
    const input = { ...f.request, task: "  Update the   login flow\nKeep the old route." };
    const coordinator = await f.launch(input);
    expect(await f.launch(input)).toEqual(coordinator);
    const workspace = (await f.paseo.workspaces.ref(coordinator.workspaceId).refresh())!;
    expect(workspace.title).toBe("Update the login flow");
    const agent = (await f.paseo.agents.ref(coordinator.agentId).refresh())!.agent;
    expect(agent.title).toBe("Update the login flow");
  } finally {
    await f.close();
  }
}, 60000);

test("No project sends task data only to the coordinator even when workspace naming is configured", async () => {
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    const { entries } = await f.paseo.providers.waitForReady();
    expect(entries.filter((entry) => entry.enabled).map((entry) => entry.provider)).toEqual([
      "codex",
    ]);
    await f.paseo.config.patch({
      metadataGeneration: { providers: [{ provider: "codex", model: f.request.config.model }] },
    });
    const attachment = attachmentSchema.parse(
      await f.rpc("attachments.upload", {
        fileName: "requirements.txt",
        mimeType: "text/plain",
        data: "eA==",
      }),
    );
    const request: TaskLaunch = {
      ...f.request,
      coordinatorProject: NO_PROJECT,
      attachments: [attachment],
    };
    const launchCount = f.launches.length;
    const coordinator = await f.launch(request);
    const prompt = await deadline(f.firstPrompt.promise, "coordinator prompt");
    expect(JSON.stringify(prompt)).toContain(request.task);
    expect(JSON.stringify(prompt)).toContain(attachment.fileName);
    // Naming is scheduled asynchronously by the stock daemon.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(f.launches.slice(launchCount).map(({ context }) => context?.agentId)).toEqual([
      coordinator.agentId,
    ]);
    expect(f.prompts).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("No project refuses to send the prompt when the daemon does not report a managed directory", async () => {
  const f = await fixture();
  try {
    const paseo = {
      ...f.paseo,
      workspaces: {
        ...f.paseo.workspaces,
        async create(input: Parameters<typeof f.paseo.workspaces.create>[0]) {
          const workspace = await f.paseo.workspaces.create(input);
          return {
            ...workspace,
            current: () => ({ ...workspace.current()!, workspaceDirectory: "" }),
          };
        },
      },
    };
    await expect(
      launchTask(
        { ...f.request, coordinatorProject: NO_PROJECT },
        paseo,
        new AttachmentStore(f.attachmentDirectory),
      ),
    ).rejects.toThrow("Paseo did not return a managed directory");
    expect(f.prompts).toEqual([]);
    expect((await f.paseo.workspaces.list()).entries).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("No project delivers the prompt once when the send response is lost", async () => {
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    const image = attachmentSchema.parse(
      await f.rpc("attachments.upload", {
        fileName: "reference.png",
        mimeType: "image/png",
        data: TEST_PNG,
      }),
    );
    const request: TaskLaunch = {
      ...f.request,
      coordinatorProject: NO_PROJECT,
      attachments: [image],
    };
    const paseo = {
      ...f.paseo,
      agents: {
        ...f.paseo.agents,
        ref(id: string) {
          const agent = f.paseo.agents.ref(id);
          return {
            ...agent,
            async send(...args: Parameters<typeof agent.send>) {
              await agent.send(...args);
              throw new Error("Prompt response lost");
            },
          };
        },
      },
    };
    await expect(
      launchTask(request, paseo, new AttachmentStore(f.attachmentDirectory)),
    ).rejects.toThrow("Prompt response lost");
    const prompt = await deadline(f.firstPrompt.promise, "coordinator prompt");
    expect(prompt).toEqual(
      expect.arrayContaining([{ type: "image", data: TEST_PNG, mimeType: "image/png" }]),
    );
    const retried = await f.launch(request);
    expect(retried.agentId).toBe(request.id);
    expect((await f.paseo.workspaces.list()).entries.map(({ id }) => id)).toEqual([
      retried.workspaceId,
    ]);
    expect(f.launches.map(({ context }) => context?.agentId)).toEqual([retried.agentId]);
    expect(f.prompts).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 60000);

test("No project reopens the same coordinator before and after recovering from a refused turn", async () => {
  const f = await fixture(false, undefined, { projectOptions: true });
  try {
    f.turnFailures.remaining = 1;
    const request: TaskLaunch = { ...f.request, coordinatorProject: NO_PROJECT };
    const coordinator = await f.launch(request);
    const agent = f.paseo.agents.ref(coordinator.agentId);
    expect(await agent.refresh()).toMatchObject({
      agent: { status: "error", workspaceId: coordinator.workspaceId },
    });

    // The test provider can start turns again. The old message receipt still owns the prompt.
    expect(f.turnFailures.remaining).toBe(0);
    expect(await f.launch(request)).toEqual(coordinator);
    expect(await f.launch(request)).toEqual(coordinator);
    expect((await f.paseo.workspaces.list()).entries.map(({ id }) => id)).toEqual([
      coordinator.workspaceId,
    ]);
    expect((await f.paseo.agents.list()).entries.map(({ agent }) => agent.id)).toEqual([
      coordinator.agentId,
    ]);
    expect(f.prompts).toHaveLength(1);

    await agent.send("Try again from the coordinator chat");
    await agent.waitForFinish(10000);
    expect(await agent.refresh()).toMatchObject({ agent: { status: "idle" } });
    expect(await f.launch(request)).toEqual(coordinator);
    expect(f.prompts).toHaveLength(2);

    await agent.send("WORKER: keep the recovered coordinator active");
    expect(await agent.refresh()).toMatchObject({ agent: { status: "running" } });
    expect(await f.launch(request)).toEqual(coordinator);
    expect(f.prompts).toHaveLength(3);

    f.workers.resolve();
    await agent.waitForFinish(10000);
    await agent.archive();
    await expect(f.launch(request)).rejects.toThrow();
    expect(await agent.refresh()).toMatchObject({ agent: { archivedAt: expect.any(String) } });
    expect(f.prompts).toHaveLength(3);
  } finally {
    await f.close();
  }
}, 60000);

test.each(["workspace", "coordinator"])(
  "resumes a launch whose %s was created before workspaces had titles",
  async (stage) => {
    const f = await fixture();
    try {
      const first = f.request.projects[0]!;
      // The workspace request of plugin versions before 0.3.0.
      const workspace = await f.paseo.workspaces.create({
        source: { kind: "directory", path: first.projectRootPath, projectId: first.projectId },
        idempotencyKey: `multi-project:${f.request.id}:context`,
      });
      const created = stage === "coordinator" ? await f.launch() : null;
      const retried = await f.launch();
      expect(retried.workspaceId).toBe(workspace.id);
      if (created) expect(retried).toEqual(created);
      expect((await f.paseo.workspaces.list()).entries.map(({ id }) => id)).toEqual([workspace.id]);
      expect((await f.paseo.agents.list()).entries.map(({ agent }) => agent.id)).toEqual([
        retried.agentId,
      ]);

      // A key used for another directory is a real conflict and still fails.
      const id = "7d0f3f0c-9a43-4d0c-8a53-0d6f4c1f2b11";
      const other = f.request.projects[1]!;
      await f.paseo.workspaces.create({
        source: { kind: "directory", path: other.projectRootPath, projectId: other.projectId },
        idempotencyKey: `multi-project:${id}:context`,
      });
      await expect(f.launch({ ...f.request, id })).rejects.toThrow(
        "workspace_request_key_conflict",
      );
    } finally {
      await f.close();
    }
  },
  60000,
);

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
        f.rpc("tasks.archive", { agentId: unrelated.id, archiveWorkers: true }),
      ).rejects.toThrow("coordinator");
      const result = archiveRpc.output.parse(await f.rpc("tasks.archive", input));
      expect(result.workspaceCleanupErrors || []).toEqual([]);
      await f.rpc("tasks.archive", input);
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
      else expect(await ownWorkspace.refresh()).not.toBeNull();
      expect(await otherWorkspace.refresh()).not.toBeNull();
      for (const project of f.projects) await access(project.projectRootPath);
      expect((await f.paseo.projects.list()).projects).toHaveLength(f.projects.length);
      expect(tasksRpc.output.parse(await f.rpc(tasksRpc.name, {})).tasks).toEqual([]);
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
    const result = archiveRpc.output.parse(
      await f.rpc(archiveRpc.name, {
        agentId: coordinator.agentId,
        archiveWorkers: true,
        archiveEmptyWorkspaces: true,
      }),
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
      const interrupted = {
        ...f.paseo,
        workspaces: {
          ...f.paseo.workspaces,
          ref(input: Parameters<typeof f.paseo.workspaces.ref>[0]) {
            const workspace = f.paseo.workspaces.ref(input);
            return {
              ...workspace,
              archive: async () => {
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
      expect(await f.paseo.workspaces.ref(coordinator.workspaceId).refresh()).not.toBeNull();
      const retried = await archiveTask(input, f.paseo);
      expect(retried.workspaceCleanupErrors).toEqual([]);
      expect(await f.paseo.workspaces.ref(coordinator.workspaceId).refresh()).toBeNull();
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

test.each([
  [false, undefined],
  [true, undefined],
  [false, NO_PROJECT],
  [true, NO_PROJECT],
] as const)(
  "uploads and imports attachments and shares durable file paths with workers native=%s placement=%s",
  async (native, coordinatorProject) => {
    const f = await fixture(native);
    try {
      const content = "Shared requirements: update both selected projects.\n";
      const hostPath = path.join(f.root, "requirements.md");
      await writeFile(hostPath, content);
      const text = attachmentSchema.parse(await f.rpc("attachments.import", { path: hostPath }));
      const png = TEST_PNG;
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
      const request = { ...f.request, attachments, coordinatorProject };
      const coordinator = await f.launch(request);
      expect(await f.launch(request)).toEqual(coordinator);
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
      if (coordinatorProject === NO_PROJECT) {
        const reopened = await f.paseo.agents.ref(coordinator.agentId).reload();
        expect(reopened).toMatchObject({ agent: { id: coordinator.agentId }, project: null });
        expect(f.resumedAgentIds).toContain(coordinator.agentId);
        expect((await f.tools(coordinator.agentId)).names()).toContain(DISCOVERY_TOOL);
      }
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
        if (coordinatorProject === NO_PROJECT) {
          expect((await worker.reload())?.agent.id).toBe(worker.id);
          expect(f.resumedAgentIds).toContain(worker.id);
          const reopenedTools = await f.tools(worker.id);
          expect((await reopenedTools.invoke(ATTACHMENTS_TOOL, {})).structuredContent).toEqual({
            attachments: expectedFiles,
          });
        }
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
      f.rpc(launchRpc.name, {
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
    await expect(
      f.launch({
        ...f.request,
        coordinatorProject: NO_PROJECT,
        attachments: [{ ...file, fileName: "changed.txt" }],
      }),
    ).rejects.toThrow("Cannot read attachment");
    expect((await f.paseo.agents.list()).entries).toEqual([]);
    expect((await f.paseo.workspaces.list()).entries).toEqual([]);
  } finally {
    await f.close();
  }
}, 60000);
