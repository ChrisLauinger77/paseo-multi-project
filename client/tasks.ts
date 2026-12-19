import { listTaskAgents, type TaskApi, type PaseoAgent } from "./agents";
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  launchSchema,
  type TaskLaunch,
  type TaskLaunchResult,
  RUN_METADATA,
  CANCELLED_METADATA,
  LAUNCH_METADATA,
  type CancelRequest,
  type CancelResult,
  type CoordinatorResult,
  type FailureReceipt,
  deriveTitle,
  coordinatorWorkspaceSchema,
  type CoordinatorRequest,
} from "../shared/contracts";
import { archiveEmptyWorkspaces, isLaunchWorkspace } from "./workspace-cleanup";

export type TaskSummary = Awaited<ReturnType<typeof listTasks>>["tasks"][number];

// Retain the snapshot to block delayed requests even after manual archival.
// A replay without this hint still checks the daemon for the coordinator.
const snapshots = new WeakMap<TaskLaunch, CoordinatorRequest["workspace"]>();
const goneMessage = "The launch workspace is gone.";
const duplicateMessage =
  "Several workspaces match this launch. Check them in Paseo. No workspace was archived.";

async function findLaunchWorkspace(paseo: TaskApi, runId: string) {
  let cursor: string | undefined;
  let match: CancelRequest["workspace"] | undefined;
  do {
    const page = await paseo.workspaces.list({
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const workspace of page.entries) {
      if (!isLaunchWorkspace(workspace, runId)) continue;
      if (match) return null; // Check registration without touching either workspace.
      match = coordinatorWorkspaceSchema.parse(workspace);
    }
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return match;
}

async function failedLaunch(
  paseo: TaskApi,
  runId: string,
  workspaceId: string,
  error: string,
): Promise<TaskLaunchResult> {
  const errors = await archiveEmptyWorkspaces(new Set([workspaceId]), paseo, {
    workspaceId,
    runId,
    failedLaunch: true,
  });
  return {
    retryWithNewIdentity: true,
    workspaceId,
    error: errors.length ? error + " Workspace cleanup: " + errors.join("; ") : error,
  };
}

type CancelLaunch = (request: CancelRequest) => Promise<CancelResult>;

async function cancelLaunch(
  paseo: TaskApi,
  cancel: CancelLaunch,
  input: TaskLaunch,
  error: unknown,
  launchWorkspace?: CancelRequest["workspace"],
): Promise<TaskLaunchResult> {
  let workspace = launchWorkspace;
  let status: CancelResult;
  try {
    if (workspace === undefined) {
      workspace = await findLaunchWorkspace(paseo, input.id);
      if (workspace === undefined) throw error;
      if (workspace === null) error = new Error(duplicateMessage);
    }
    status = await cancel({ runId: input.id, workspace });
  } catch {
    // Cleanup is unconfirmed. Keep the original error and request identity.
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (status === "pending")
    return { pending: true, workspaceId: workspace?.id ?? null, error: message };
  const existing = await findCoordinator(input, paseo);
  if (existing) return existing;
  if (status === "registered") throw error;
  if (status === "retained")
    throw new Error(
      message +
        " Paseo did not confirm delivery. The workspace was kept. Check Recent tasks and retry after correcting the error.",
    );
  if (status === "gone")
    return { retryWithNewIdentity: true, workspaceId: workspace?.id ?? null, error: message };
  if (!workspace) throw error;
  return failedLaunch(paseo, input.id, workspace.id, message);
}

async function findCoordinator(input: TaskLaunch, paseo: TaskApi) {
  // The run UUID is also the coordinator ID. Recover a lost reply before
  // consulting the provider catalog or checking attachments again.
  const existing = (await paseo.agents.ref(input.id).refresh())?.agent;
  if (existing) {
    if (
      !existing.workspaceId ||
      existing.labels[TASK_LABEL] !== "true" ||
      existing.labels[PLUGIN_LABEL] !== "true" ||
      existing.labels[INPUT_LABEL] !== JSON.stringify(input)
    )
      throw new Error("This launch identity is already in use.");
    // A previous plugin instance may have stopped between registration and
    // clearing cancellation. Only repair a verified coordinator and workspace.
    try {
      if (existing.metadata?.[LAUNCH_METADATA])
        await paseo.agents.ref(existing.id).setMetadata({ [LAUNCH_METADATA]: null });
      const workspace = paseo.workspaces.ref(existing.workspaceId);
      const snapshot = await workspace.refresh();
      if (
        snapshot?.id === existing.workspaceId &&
        isLaunchWorkspace(snapshot, input.id) &&
        snapshot.metadata?.[CANCELLED_METADATA]
      )
        await workspace.setMetadata({ [CANCELLED_METADATA]: null });
    } catch {
      console.warn(`Could not clear launch metadata for coordinator ${existing.id}.`);
    }
    return { agentId: existing.id, workspaceId: existing.workspaceId };
  }
}

interface LaunchApi {
  validate(input: TaskLaunch): Promise<unknown>;
  create(input: CoordinatorRequest): Promise<CoordinatorResult>;
  wait(input: TaskLaunch): Promise<CoordinatorResult | null>;
  cancel: CancelLaunch;
  acknowledge(receipt: FailureReceipt): Promise<unknown>;
}

// The app can see No project workspaces and agents on Paseo 0.22. The
// server can also report a creation that has not registered an agent yet.
export async function launchTask(
  raw: TaskLaunch,
  paseo: TaskApi,
  api: LaunchApi,
  keepWaiting?: (waiting?: boolean) => boolean,
): Promise<TaskLaunchResult> {
  const input = launchSchema.parse(raw);
  const existing = await findCoordinator(input, paseo);
  if (existing) return existing;

  let result = await api.wait(input);
  let snapshot: CoordinatorRequest["workspace"] | undefined;
  if (!result) {
    try {
      await api.validate(input);
    } catch (error) {
      return cancelLaunch(paseo, api.cancel, input, error);
    }
    try {
      const workspace = await paseo.workspaces.create({
        source: { kind: "managed_directory" },
        title: deriveTitle(input.task),
        metadata: { [RUN_METADATA]: input.id },
        idempotencyKey: `multi-project:${input.id}:context`,
      });
      snapshot = coordinatorWorkspaceSchema.parse(workspace.current());
    } catch (error) {
      if (!missingDirectory(error)) throw error;
      return cancelLaunch(
        paseo,
        api.cancel,
        input,
        new Error(goneMessage),
        snapshots.get(raw) ?? null,
      );
    }
    snapshots.set(raw, snapshot);
    result = await api.create({ task: input, workspace: snapshot });
  }
  while ("pending" in result && keepWaiting?.()) {
    // Only observe the original operation. A reload can lose its in-memory
    // state, so recover a registered agent before offering a manual retry.
    const next = await api.wait(input);
    // A detached caller must not perform cancellation or cleanup. Only the
    // current submission can leave the waiting UI and handle a final result.
    if (!keepWaiting(Boolean(next && "pending" in next))) return result;
    if (!next) return (await findCoordinator(input, paseo)) ?? result;
    result = next;
  }
  if ("failureId" in result) {
    // Only the current submission may acknowledge the specific failure
    // it received. Lost acknowledgements leave it available on retry.
    const { workspaceId, failureId, message } = result;
    const acknowledge = () => {
      void api.acknowledge({ runId: input.id, failureId }).catch(() => {});
    };
    if (keepWaiting) return { pending: true, workspaceId, error: message, acknowledge };
    acknowledge();
    throw new Error(message);
  }
  if ("error" in result)
    return cancelLaunch(
      paseo,
      api.cancel,
      input,
      new Error(result.error),
      snapshot ?? snapshots.get(raw),
    );
  return result;
}

function missingDirectory(error: unknown) {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && typeof error.code === "string")
    return ["DIRECTORY_NOT_FOUND", "WORKSPACE_NOT_FOUND"].includes(error.code.toUpperCase());
  if (
    "name" in error &&
    ["DirectoryNotFoundError", "WorkspaceNotFoundError"].includes(String(error.name))
  )
    return true;
  // The 0.22 SDK reports archived managed directories through a plain Error.
  return (
    error instanceof Error &&
    error.name === "Error" &&
    error.message.startsWith("Directory not found: ")
  );
}

function summary(agent: PaseoAgent) {
  return {
    id: agent.id,
    title: agent.title || "Untitled agent",
    status: agent.status,
    permissions: agent.pendingPermissions.length,
    workspaceId: agent.workspaceId ?? null,
  };
}
export async function listTasks(paseo: TaskApi) {
  const agents = await listTaskAgents(paseo);
  return {
    tasks: agents
      .filter(
        (a) =>
          !a.archivedAt && !a.labels["paseo.parent-agent-id"] && a.labels[TASK_LABEL] === "true",
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((a) => ({
        ...summary(a),
        workers: agents
          .filter((c) => !c.archivedAt && c.labels["paseo.parent-agent-id"] === a.id)
          .map(summary),
      })),
  };
}
