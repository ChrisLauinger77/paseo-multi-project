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
// A missing agent alone cannot prove that a provider which passed the
// creation hook has finished. Only a definite failure retracts this receipt.
const REGISTRATION_METADATA = "multi-project.registration-started";
const claim = z.object({ runId: z.uuid(), directory: z.string() });

// The host has resolved the actual workspace, and this hook runs inside
// registration for the agent ID. Consume the claim before Paseo saves the agent.
export async function verifyCoordinatorDirectory(
  { request }: PluginHookPayload<"agent.create.before">,
  { paseo }: PluginHookContext,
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
  await workspace.setMetadata({});
  const current = workspace.current()?.metadata;
  if (current?.[RUN_METADATA] !== runId || current[CANCELLED_METADATA])
    throw new Error("This launch was cancelled or the workspace changed.");
  await workspace.setMetadata({ [REGISTRATION_METADATA]: true });
  const admitted = workspace.current()?.metadata;
  if (
    admitted?.[RUN_METADATA] !== runId ||
    admitted[CANCELLED_METADATA] ||
    admitted[REGISTRATION_METADATA] !== true
  )
    throw new Error("This launch was cancelled or the workspace changed.");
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

async function coordinatorWorkspace(
  snapshot: CoordinatorRequest["workspace"],
  runId: string,
  paseo: PluginHandlerContext["paseo"],
) {
  if (snapshot.metadata[RUN_METADATA] !== runId)
    throw new Error("Workspace does not match this launch.");
  // The server connection on 0.22 omits No project workspaces. Reject
  // project placements it can see before accepting an app-supplied snapshot.
  const current = await paseo.workspaces.ref(snapshot.id).refresh();
  if (
    current &&
    (current.projectId !== null ||
      current.workspaceKind !== "directory" ||
      current.metadata?.[RUN_METADATA] !== runId)
  )
    throw new Error("Expected this launch's No project workspace.");
  if (current && current.workspaceDirectory !== snapshot.workspaceDirectory)
    throw new Error("Coordinator directory does not match the host workspace.");
  // The SDK expects its entire snapshot, including opaque host fields that
  // the RPC passes through. Only the ID and directory are used for placement.
  const workspace = paseo.workspaces.ref(current ?? (snapshot as unknown as Workspace));
  // An empty patch returns the daemon's metadata even for hidden workspaces.
  await workspace.setMetadata({});
  if (workspace.current()?.metadata?.[RUN_METADATA] !== runId)
    throw new Error("Workspace does not match this launch.");
  return workspace;
}

export async function createCoordinator(
  { task, workspace: snapshot }: CoordinatorRequest,
  paseo: PluginHandlerContext["paseo"],
  store: AttachmentStore,
  lifetime?: AbortSignal,
): Promise<CoordinatorResult> {
  const workspace = await coordinatorWorkspace(snapshot, task.id, paseo);
  if (workspace.current()?.metadata?.[CANCELLED_METADATA])
    return {
      workspaceId: workspace.id,
      cancelled: true,
      error: "This launch was cancelled. Start the task again.",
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
  let failedBeforeRegistration = false;

  try {
    // No await between this check and submitting to Paseo. An unloaded
    // instance no longer has the hook that verifies the directory.
    lifetime?.throwIfAborted();
    const coordinator = await workspace.agents.create({
      onEvent: (snapshot) => {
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
    });
    return { agentId: coordinator.id, workspaceId: workspace.id };
  } catch (error) {
    if (!failedBeforeRegistration) throw error;
    // The app confirms cancellation independently before cleanup. Preserve
    // the provider error even when this first write loses its reply.
    const failure = {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
    };
    try {
      await workspace.setMetadata({ [CANCELLED_METADATA]: true, [REGISTRATION_METADATA]: null });
      return { ...failure, cancelled: true };
    } catch {
      // Preserve the known outcome even if recording cancellation failed.
      await workspace.setMetadata({ [REGISTRATION_METADATA]: null }).catch(() => {});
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
      await workspace.setMetadata({ [CANCELLED_METADATA]: true });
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
    if (workspace.current()?.metadata?.[REGISTRATION_METADATA]) {
      // The hook ran, but we have no definite failure. A host may report a
      // miss before registration completes. Keep the same ID and directory.
      await workspace.setMetadata({});
      if (workspace.current()?.metadata?.[REGISTRATION_METADATA]) {
        await workspace.setMetadata({ [CANCELLED_METADATA]: null });
        return "pending";
      }
    }
    return "cancelled";
  }
  if (workspace) {
    try {
      await workspace.setMetadata({ [CANCELLED_METADATA]: null });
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

  function wait(task: TaskLaunch) {
    const run = active.get(task.id);
    if (run?.kind !== "create") return null;
    if (run.task !== JSON.stringify(task))
      throw new Error("This launch identity is already in use.");
    return run.call.wait();
  }

  return {
    wait,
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
      const work = createCoordinator(request, paseo, store, lifetime.signal);
      const call = sharedOperation<CoordinatorResult>(work, pending, waitMs, () =>
        active.delete(task.id),
      );
      active.set(task.id, {
        kind: "create",
        task: JSON.stringify(task),
        workspaceId: workspace.id,
        call,
      });
      return call.wait();
    },
    async cancel(request: CancelRequest, paseo: Paseo): Promise<CancelResult> {
      const { runId, workspace } = request;
      const current = active.get(runId);
      if (lifetime.signal.aborted || current?.kind === "create") return "pending";
      if (current) return current.workspaceId === workspace?.id ? current.call.wait() : "pending";
      const call = sharedOperation<CancelResult>(
        cancelCoordinator(request, paseo),
        "pending",
        waitMs,
        () => active.delete(runId),
      );
      active.set(runId, { kind: "cancel", workspaceId: workspace?.id, call });
      return call.wait();
    },
    dispose() {
      lifetime.abort();
      for (const run of active.values()) run.call.dispose();
      active.clear();
    },
  };
}
