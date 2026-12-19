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
  deriveTitle,
  coordinatorWorkspaceSchema,
  type CoordinatorRequest,
} from "../shared/contracts";
import { archiveEmptyWorkspaces, isLaunchWorkspace } from "./workspace-cleanup";

export type TaskSummary = Awaited<ReturnType<typeof listTasks>>["tasks"][number];

// The form keeps the same request object for an unchanged retry. Retain its
// last workspace even if archival removes it from the active directory.
const launchWorkspaces = new WeakMap<TaskLaunch, CancelRequest["workspace"]>();
const goneMessage = "The launch workspace is gone.";
const pendingMessage = "Coordinator creation is still pending. Retry this task.";

async function findLaunchWorkspace(paseo: TaskApi, runId: string) {
  let cursor: string | undefined;
  let match: CancelRequest["workspace"] | undefined;
  do {
    const page = await paseo.workspaces.list({
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const workspace of page.entries) {
      if (!isLaunchWorkspace(workspace, runId)) continue;
      if (match) return; // Cannot identify the correct directory safely.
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
    if (workspace === undefined) workspace = await findLaunchWorkspace(paseo, input.id);
    if (workspace === undefined) throw error;
    status = await cancel({ runId: input.id, workspace });
  } catch {
    // Cleanup is unconfirmed. Keep the original error and request identity.
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (status === "pending") throw new Error(`${message} ${pendingMessage}`);
  const existing = await findCoordinator(input, paseo);
  if (existing) return existing;
  if (status === "registered") throw error;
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

// The app SDK opts into No project workspaces. Paseo 0.22.0's server plugin SDK
// cannot see them or their agents, even when it initiates the creation.
export async function launchTask(
  raw: TaskLaunch,
  paseo: TaskApi,
  {
    validate,
    create,
    cancel,
  }: {
    validate(input: TaskLaunch): Promise<unknown>;
    create(input: CoordinatorRequest): Promise<CoordinatorResult>;
    cancel: CancelLaunch;
  },
): Promise<TaskLaunchResult> {
  const input = launchSchema.parse(raw);
  const existing = await findCoordinator(input, paseo);
  if (existing) return existing;
  const previous = launchWorkspaces.get(raw);
  if (
    previous &&
    previous.metadata[RUN_METADATA] === input.id &&
    !(await paseo.workspaces.ref(previous.id).refresh())
  )
    return cancelLaunch(paseo, cancel, input, new Error(goneMessage), previous);
  try {
    await validate(input);
  } catch (error) {
    return cancelLaunch(paseo, cancel, input, error);
  }
  // Until a workspace reply arrives this attempt cannot have submitted an
  // agent. A replay of an archived directory on 0.22 fails before returning its ID.
  if (previous === undefined) launchWorkspaces.set(raw, null);
  let workspace;
  try {
    workspace = await paseo.workspaces.create({
      source: { kind: "managed_directory" },
      title: deriveTitle(input.task),
      metadata: { [RUN_METADATA]: input.id },
      idempotencyKey: `multi-project:${input.id}:context`,
    });
  } catch (error) {
    if (
      previous !== undefined &&
      error instanceof Error &&
      error.message.startsWith("Directory not found: ")
    )
      return cancelLaunch(paseo, cancel, input, new Error(goneMessage), previous);
    throw error;
  }
  const snapshot = coordinatorWorkspaceSchema.parse(workspace.current());
  launchWorkspaces.set(raw, snapshot);
  const result = await create({ task: input, workspace: snapshot });
  if ("pending" in result) throw new Error(pendingMessage);
  if ("error" in result)
    return cancelLaunch(paseo, cancel, input, new Error(result.error), snapshot);
  return result;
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
