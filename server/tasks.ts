import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  PluginHandlerContext,
  PluginHookPayload,
  PluginHookContext,
} from "@getpaseo/plugin/server";
import {
  TASK_LABEL,
  deriveTitle,
  PLUGIN_LABEL,
  INPUT_LABEL,
  RUN_METADATA,
  LAUNCH_METADATA,
  type CancelRequest,
  type CancelResult,
  CANCELLED_METADATA,
  type CoordinatorRequest,
  type CoordinatorResult,
  type FailureReceipt,
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  launchSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { AttachmentStore, isVisionImage } from "./attachments";
import { listProjects, validateTargets } from "./projects";
import { buildOrchestrationPrompt } from "../shared/prompt";
import { readFeatures } from "./catalog";

type Paseo = PluginHandlerContext["paseo"];
type Workspace = Awaited<ReturnType<Paseo["workspaces"]["list"]>>["entries"][number];
const LEGACY_REGISTRATION = "multi-project.registration-started";
const IN_TRANSIT = "multi-project.awaiting-hook";
// Covers delivery to the daemon only. Registration and provider startup
// must be checked separately, regardless of how old the handoff is.
const DELIVERY_WINDOW_MS = 30_000;
const UNLOAD_WAIT_MS = 750;
const handoff = z.object({ directory: z.string(), expiresAt: z.number() });
function deliveryWindow(directory: string) {
  return { directory, expiresAt: Date.now() + DELIVERY_WINDOW_MS };
}

const claim = z.object({ runId: z.uuid(), directory: z.string() });

// The host has resolved the actual workspace, and this hook runs inside
// registration for the agent ID. Consume the claim before Paseo saves the agent.
export async function verifyCoordinatorDirectory(
  { request }: PluginHookPayload<"agent.create.before">,
  { paseo }: PluginHookContext,
  delivered?: (runId: string) => void,
) {
  const metadata = { ...request.metadata };
  if (!(LAUNCH_METADATA in metadata)) return;
  const { runId, directory } = claim.parse(metadata[LAUNCH_METADATA]);
  if (!request.workspaceId || request.config.cwd !== directory)
    throw new Error("Coordinator directory does not match the host workspace.");
  // A snapshot-backed handle retains the daemon's merged metadata even
  // when this connection cannot list No project workspaces.
  const workspace = paseo.workspaces.ref({
    id: request.workspaceId,
    workspaceDirectory: directory,
  } as Workspace);
  // The merged response both acknowledges delivery and observes cancellation.
  // Never publish a durable "running" bit, even on a rejected request.
  await workspace.setMetadata({ [IN_TRANSIT]: null, [LEGACY_REGISTRATION]: null });
  const current = workspace.current()?.metadata;
  if (current?.[RUN_METADATA] !== runId || current[CANCELLED_METADATA])
    throw new Error("This launch was cancelled or the workspace changed.");
  delivered?.(runId);
  delete metadata[LAUNCH_METADATA];
  return { ...request, metadata };
}

async function checkLaunch(
  raw: TaskLaunch,
  paseo: PluginHandlerContext["paseo"],
  store: AttachmentStore,
) {
  const input = launchSchema.parse(raw);
  validateTargets(input.projects, await listProjects(paseo), input.isolation);
  const { config } = await paseo.config.get();
  if (config.mcp.enabled === false || !config.mcp.injectIntoAgents)
    throw new Error(
      "Enable Paseo tools in the host configuration before launching a multi-project task.",
    );
  const policy = config.providers[input.config.provider]?.paseoTools;
  if (
    policy?.enabled === false ||
    [
      "create_workspace",
      "create_agent",
      DISCOVERY_TOOL,
      ...(input.attachments?.length ? [ATTACHMENTS_TOOL] : []),
    ].some((t) => policy?.disabledTools?.includes(t))
  )
    throw new Error("The selected provider's tool policy disables a required multi-project tool.");
  const snapshot = await paseo.providers.waitForReady();
  const provider = snapshot.entries.find((p) => p.provider === input.config.provider);
  if (!provider?.enabled || provider.status !== "ready")
    throw new Error(provider?.error || "The selected provider is not ready on this host.");
  if (!provider.models?.some((m) => m.id === input.config.model && m.isSelectable !== false))
    throw new Error("The selected model is no longer available. Refresh the provider catalog.");
  await readFeatures({ config: input.config }, paseo);
  const files = await store.resolve(input.attachments || []);
  return { input, files };
}

export async function validateLaunch(
  input: TaskLaunch,
  paseo: PluginHandlerContext["paseo"],
  store: AttachmentStore,
) {
  await checkLaunch(input, paseo, store);
  return {};
}

// A caller that cannot prove workspace ownership must not create a
// cached launch outcome for that run.
class InvalidWorkspace extends Error {}

async function coordinatorWorkspace(
  snapshot: CoordinatorRequest["workspace"],
  runId: string,
  paseo: PluginHandlerContext["paseo"],
) {
  if (snapshot.metadata[RUN_METADATA] !== runId)
    throw new InvalidWorkspace("Workspace does not match this launch.");
  // The server connection on 0.22 omits No project workspaces. Reject
  // project placements it can see before accepting an app-supplied snapshot.
  const current = await paseo.workspaces.ref(snapshot.id).refresh();
  if (
    current &&
    (current.projectId !== null ||
      current.workspaceKind !== "directory" ||
      current.metadata?.[RUN_METADATA] !== runId)
  )
    throw new InvalidWorkspace("Expected this launch's No project workspace.");
  if (current && current.workspaceDirectory !== snapshot.workspaceDirectory)
    throw new InvalidWorkspace("Coordinator directory does not match the host workspace.");
  // The SDK expects its entire snapshot, including opaque host fields that
  // the RPC passes through. Only the ID and directory are used for placement.
  const workspace = paseo.workspaces.ref(current ?? (snapshot as unknown as Workspace));
  // An empty patch returns the daemon's metadata even for hidden workspaces.
  await workspace.setMetadata({});
  if (workspace.current()?.metadata?.[RUN_METADATA] !== runId)
    throw new InvalidWorkspace("Workspace does not match this launch.");
  return workspace;
}

export async function createCoordinator(
  { task, workspace: snapshot }: CoordinatorRequest,
  paseo: PluginHandlerContext["paseo"],
  store: AttachmentStore,
  lifetime?: AbortSignal,
  submitted?: (request: Promise<unknown>) => void,
): Promise<CoordinatorResult> {
  const workspace = await coordinatorWorkspace(snapshot, task.id, paseo);
  const initial = workspace.current()?.metadata;
  if (initial?.[CANCELLED_METADATA])
    return {
      workspaceId: workspace.id,
      cancelled: true,
      error: "This launch was cancelled. Start the task again.",
    };
  // No project can be hidden from refresh(). Paseo resolves the actual cwd
  // from the workspace ID and supplies it to the synchronous agent hook.
  // Never wait for a fire-and-forget workspace.create.after notification.
  const previous = handoff.safeParse(initial?.[IN_TRANSIT]);
  if (previous.success && previous.data.directory !== snapshot.workspaceDirectory)
    return {
      workspaceId: workspace.id,
      error: "Coordinator directory does not match the host workspace.",
    };
  const title = deriveTitle(task.task);
  let checked;
  try {
    checked = await checkLaunch(task, paseo, store);
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
    };
  }
  lifetime?.throwIfAborted();
  const { input, files } = checked;
  const attachments = files.map(({ bytes: _bytes, ...file }) => file);
  const images = files
    .filter((file) => isVisionImage(file.mimeType))
    .map((file) => ({ data: file.bytes.toString("base64"), mimeType: file.mimeType }));
  const agentConfig = {
    ...input.config,
    provider: `${input.config.provider}/${input.config.model}`,
  };
  let receivedFailure = false;
  let failedBeforeRegistration = false;
  const options: Parameters<typeof workspace.agents.create>[0] = {
    onEvent: (snapshot) => {
      receivedFailure = snapshot.phase === "failed";
      failedBeforeRegistration =
        snapshot.phase === "failed" &&
        snapshot.outcomeUnknown === false &&
        snapshot.failedStage === "agent" &&
        !snapshot.agent;
    },
    agentId: input.id,
    metadata: { [LAUNCH_METADATA]: { runId: input.id, directory: snapshot.workspaceDirectory } },
    config: agentConfig,
    title,
    attachments: attachments.map((file) => ({ type: "uploaded_file" as const, ...file })),
    images,
    idempotencyKey: `multi-project:${input.id}:coordinator`,
    labels: {
      [TASK_LABEL]: "true",
      [PLUGIN_LABEL]: "true",
      [INPUT_LABEL]: JSON.stringify(input),
    },
    prompt: buildOrchestrationPrompt({
      task: input.task,
      projects: input.projects,
      isolation: input.isolation,
      agent: input.config,
      attachments,
    }),
  };
  const delivery = deliveryWindow(snapshot.workspaceDirectory);
  await workspace.setMetadata({ [IN_TRANSIT]: delivery });
  const current = workspace.current()?.metadata;
  if (lifetime?.aborted || current?.[RUN_METADATA] !== task.id || current[CANCELLED_METADATA]) {
    if (!initial?.[IN_TRANSIT]) await workspace.setMetadata({ [IN_TRANSIT]: null });
    lifetime?.throwIfAborted();
    return {
      workspaceId: workspace.id,
      error: "This launch was cancelled or the workspace changed.",
    };
  }
  // Leave at least half the delivery window for the request itself.
  const recorded = handoff.safeParse(current[IN_TRANSIT]);
  if (
    !recorded.success ||
    recorded.data.directory !== delivery.directory ||
    recorded.data.expiresAt !== delivery.expiresAt ||
    delivery.expiresAt - Date.now() < DELIVERY_WINDOW_MS / 2
  )
    throw new Error("The workspace was not ready in time. Retry this task.");
  try {
    const creation = workspace.agents.create(options);
    submitted?.(creation);
    const coordinator = await creation;
    return { agentId: coordinator.id, workspaceId: workspace.id };
  } catch (error) {
    if (!failedBeforeRegistration) {
      // A failure event confirms delivery even if it cannot tell us whether
      // the agent registered. A broken connection alone proves neither.
      if (receivedFailure) await workspace.setMetadata({ [IN_TRANSIT]: null }).catch(() => {});
      throw error;
    }
    // The app confirms cancellation independently before cleanup. Preserve
    // the provider error even when this first write loses its reply.
    const failure = {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
    };
    try {
      await workspace.setMetadata({ [CANCELLED_METADATA]: true, [IN_TRANSIT]: null });
      return { ...failure, cancelled: true };
    } catch {
      // Preserve the known outcome even if recording cancellation failed.
      await workspace.setMetadata({ [IN_TRANSIT]: null }).catch(() => {});
      return failure;
    }
  }
}

// The 0.22 SDK turns metadata rejections into plain Errors. Prefer a
// structured signal when available and keep the text fallback entity-specific.
function missing(error: unknown, entity: "Agent" | "Workspace", id: string) {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && typeof error.code === "string")
    return error.code.toUpperCase() === `${entity.toUpperCase()}_NOT_FOUND`;
  if ("name" in error && error.name === `${entity}NotFoundError`) return true;
  if (!(error instanceof Error) || error.name !== "Error") return false;
  const message = error.message
    .replace(id, "")
    .replace(/[:.]/g, " ")
    .trim()
    .replace(/ +/g, " ")
    .toLowerCase();
  const kind = entity.toLowerCase();
  return [
    `${kind} not found`,
    `${kind} does not exist`,
    `no such ${kind}`,
    `unknown ${kind}`,
  ].includes(message);
}

async function cancelCoordinator(
  { runId, workspace: snapshot }: CancelRequest,
  paseo: Paseo,
): Promise<CancelResult> {
  let workspace;
  if (snapshot) {
    try {
      workspace = await coordinatorWorkspace(snapshot, runId, paseo);
      await workspace.setMetadata({ [CANCELLED_METADATA]: true, [LEGACY_REGISTRATION]: null });
      const metadata = workspace.current()?.metadata;
      if (metadata?.[RUN_METADATA] !== runId || metadata[CANCELLED_METADATA] !== true)
        throw new Error("Launch cancellation was not confirmed.");
    } catch (error) {
      if (!missing(error, "Workspace", snapshot.id)) throw error;
      workspace = undefined;
    }
  }

  // This mutation queues behind registration on Paseo 0.22. It also removes
  // a placement claim left on a coordinator created while hooks were unloaded.
  try {
    await paseo.agents.ref(runId).setMetadata(workspace ? { [LAUNCH_METADATA]: null } : {});
  } catch (error) {
    if (!missing(error, "Agent", runId)) throw error;
    if (!workspace) return "gone";
    // A request could still be between the server and the hook, or the
    // hook may have been closed by the host. Protect the delivery window.
    if (workspace.current()?.metadata?.[IN_TRANSIT]) {
      // The hook can acknowledge (and reject) the request while the agent
      // check waits. Re-read before deciding to leave the workspace alone.
      await workspace.setMetadata({});
      const marker = workspace.current()?.metadata?.[IN_TRANSIT];
      // Older versions wrote true. Give that handoff one bounded window
      // from its first observation rather than treating it as live forever.
      const legacy =
        marker === true && snapshot ? deliveryWindow(snapshot.workspaceDirectory) : undefined;
      const delivery = legacy ?? handoff.safeParse(marker).data;
      if (delivery && delivery.expiresAt > Date.now()) {
        await workspace.setMetadata({
          [CANCELLED_METADATA]: null,
          ...(legacy ? { [IN_TRANSIT]: legacy } : {}),
        });
        return "retained";
      }
    }
    // Independently confirm absence. On this host a command listing for an
    // absent agent waits for registration before reporting a missing session.
    // Never invoke a command or supply a draft configuration.
    const session = await paseo.agents.ref(runId).commands();
    if (!session.error || !missing(new Error(session.error), "Agent", runId)) {
      if (!(await paseo.agents.ref(runId).timeline.refetch({ limit: 1 })).agent) throw error;
    } else {
      if (workspace.current()?.metadata?.[IN_TRANSIT])
        await workspace.setMetadata({ [IN_TRANSIT]: null });
      return "cancelled";
    }
  }
  if (workspace) {
    try {
      await workspace.setMetadata({ [CANCELLED_METADATA]: null, [IN_TRANSIT]: null });
    } catch {
      // The app retries this repair after verifying the registered agent.
      console.warn(`Could not clear cancellation for coordinator ${runId}.`);
    }
  }
  return "registered";
}

// One operation owns the SDK promise. A timed-out caller leaves the set
// without keeping a Promise.race reaction attached to a hung provider.
function sharedOperation<T>(work: Promise<T>, pending: T, waitMs: number, done: () => void) {
  const callers = new Set<(result: Promise<T> | T) => void>();
  function finish(result: Promise<T> | T) {
    done();
    for (const resolve of callers) resolve(result);
  }
  work.then(
    () => finish(work),
    () => finish(work),
  );
  return {
    wait() {
      return new Promise<T>((resolve) => {
        function reply(result: Promise<T> | T) {
          clearTimeout(timer);
          callers.delete(reply);
          resolve(result);
        }
        const timer = setTimeout(() => reply(pending), waitMs);
        callers.add(reply);
      });
    },
    dispose: () => finish(pending),
  };
}

type Operation =
  | {
      kind: "create";
      task: string;
      workspaceId: string;
      call: ReturnType<typeof sharedOperation<CoordinatorResult>>;
    }
  | {
      kind: "cancel";
      workspaceId: string | undefined;
      call: ReturnType<typeof sharedOperation<CancelResult>>;
    };

export function coordinatorLaunches(store: AttachmentStore, waitMs = 5_000) {
  const active = new Map<string, Operation>();
  const lifetime = new AbortController();
  const submitting = new Set<string>();
  let drained: (() => void) | undefined;
  function delivered(id: string) {
    submitting.delete(id);
    if (!submitting.size) drained?.();
  }

  const finished = new Map<
    string,
    {
      task: string;
      result: CoordinatorResult;
      expiry?: ReturnType<typeof setTimeout>;
    }
  >();
  function forget(id: string) {
    clearTimeout(finished.get(id)?.expiry);
    finished.delete(id);
  }

  function wait(task: TaskLaunch) {
    const run = active.get(task.id);
    if (run?.kind !== "create") {
      const completed = finished.get(task.id);
      if (!completed) return null;
      if (completed.task !== JSON.stringify(task))
        throw new Error("This launch identity is already in use.");
      return completed.result;
    }
    if (run.task !== JSON.stringify(task))
      throw new Error("This launch identity is already in use.");
    return run.call.wait();
  }

  return {
    wait,
    acknowledge({ runId, failureId }: FailureReceipt) {
      const result = finished.get(runId)?.result;
      if (result && "failureId" in result && result.failureId === failureId) forget(runId);
      return {};
    },
    verifyDirectory(payload: PluginHookPayload<"agent.create.before">, context: PluginHookContext) {
      return verifyCoordinatorDirectory(payload, context, delivered);
    },
    async create(request: CoordinatorRequest, paseo: Paseo): Promise<CoordinatorResult> {
      const { task, workspace } = request;
      const pending = { pending: true as const, workspaceId: workspace.id };
      const current = active.get(task.id);
      if (lifetime.signal.aborted || current?.kind === "cancel") return pending;
      if (current) {
        if (current.workspaceId !== workspace.id)
          throw new Error("Workspace does not match this launch.");
        return wait(task)!;
      }
      const { id } = task;
      const fingerprint = JSON.stringify(task);
      const cached = finished.get(id);
      if (cached && "failureId" in cached.result) {
        if (cached.task !== fingerprint || cached.result.workspaceId !== workspace.id)
          throw new Error("This launch identity is already in use.");
        return cached.result;
      }
      forget(id);
      const work = createCoordinator(request, paseo, store, lifetime.signal, (creation) => {
        submitting.add(id);
        const settled = () => delivered(id);
        creation.then(settled, settled);
      })
        .catch((error: unknown) => {
          if (error instanceof InvalidWorkspace) throw error;
          return {
            failureId: randomUUID(),
            workspaceId: workspace.id,
            message: error instanceof Error ? error.message : String(error),
          };
        })
        .then((result) => {
          if (!lifetime.signal.aborted) {
            // A listener can detach or lose its connection at any time. Only
            // an acknowledgement for this exact exception proves receipt.
            const expiry =
              "failureId" in result ? undefined : setTimeout(() => forget(id), 120_000);
            finished.set(id, { task: fingerprint, result, expiry });
          }
          return result;
        });
      const call = sharedOperation<CoordinatorResult>(work, pending, waitMs, () =>
        active.delete(id),
      );
      active.set(task.id, {
        kind: "create",
        task: fingerprint,
        workspaceId: workspace.id,
        call,
      });
      return call.wait();
    },
    async cancel(request: CancelRequest, paseo: Paseo): Promise<CancelResult> {
      const { runId, workspace } = request;
      const current = active.get(runId);
      if (lifetime.signal.aborted || current?.kind === "create" || submitting.has(runId))
        return "pending";
      if (current) return current.workspaceId === workspace?.id ? current.call.wait() : "pending";
      const cached = finished.get(runId);
      if (cached && "failureId" in cached.result) return "pending";
      forget(runId);
      const call = sharedOperation<CancelResult>(
        cancelCoordinator(request, paseo),
        "pending",
        waitMs,
        () => active.delete(runId),
      );
      active.set(runId, { kind: "cancel", workspaceId: workspace?.id, call });
      return call.wait();
    },
    async dispose() {
      lifetime.abort();
      for (const run of active.values()) run.call.dispose();
      active.clear();
      for (const { expiry } of finished.values()) clearTimeout(expiry);
      finished.clear();
      if (!submitting.size) return;
      // The host may already have closed hooks. Leave any unacknowledged
      // handoff to reconciliation well before the host shutdown deadline.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, UNLOAD_WAIT_MS);
        drained = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      drained = undefined;
      submitting.clear();
    },
  };
}
