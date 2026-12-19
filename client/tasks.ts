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
  SUBMISSION_PREFIX,
  type CoordinatorResult,
  deriveTitle,
  coordinatorWorkspaceSchema,
  type CoordinatorRequest,
} from "../shared/contracts";
import { archiveEmptyWorkspaces, isLaunchWorkspace } from "./workspace-cleanup";

export type TaskSummary = Awaited<ReturnType<typeof listTasks>>["tasks"][number];

async function findLaunchWorkspace(paseo: TaskApi, runId: string) {
  let cursor: string | undefined;
  let match: string | undefined;
  do {
    const page = await paseo.workspaces.list({
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const workspace of page.entries) {
      if (!isLaunchWorkspace(workspace, runId)) continue;
      if (match) return; // Cannot identify the correct directory safely.
      match = workspace.id;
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

function hasSubmission(metadata: Record<string, unknown> | undefined) {
  return Object.keys(metadata ?? {}).some((key) => key.startsWith(SUBMISSION_PREFIX));
}

async function validationFailure(
  paseo: TaskApi,
  runId: string,
  error: unknown,
  workspaceId?: string,
) {
  const id = workspaceId ?? (await findLaunchWorkspace(paseo, runId));
  if (!id) throw error;
  const workspace = paseo.workspaces.ref(id);
  const snapshot = await workspace.refresh();
  if (
    !snapshot ||
    snapshot.id !== id ||
    !isLaunchWorkspace(snapshot, runId) ||
    hasSubmission(snapshot.metadata)
  )
    throw error;

  // Empty does not imply idle. Cancel late requests and check the daemon's
  // merged metadata for a submission that raced our refresh.
  await workspace.setMetadata({ [CANCELLED_METADATA]: true });
  const metadata = workspace.current()?.metadata;
  if (metadata?.[RUN_METADATA] !== runId || !metadata[CANCELLED_METADATA]) throw error;
  if (hasSubmission(metadata)) {
    await workspace.setMetadata({ [CANCELLED_METADATA]: null });
    throw error;
  }
  return failedLaunch(paseo, runId, id, error instanceof Error ? error.message : String(error));
}

// The app SDK opts into No project workspaces. Paseo 0.22.0's server plugin SDK
// cannot see them or their agents, even when it initiates the creation.
export async function launchTask(
  raw: TaskLaunch,
  paseo: TaskApi,
  validate: (input: TaskLaunch) => Promise<unknown>,
  create: (input: CoordinatorRequest) => Promise<CoordinatorResult>,
): Promise<TaskLaunchResult> {
  const input = launchSchema.parse(raw);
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
    return { agentId: existing.id, workspaceId: existing.workspaceId };
  }
  try {
    await validate(input);
  } catch (error) {
    return validationFailure(paseo, input.id, error);
  }
  const workspace = await paseo.workspaces.create({
    source: { kind: "managed_directory" },
    title: deriveTitle(input.task),
    metadata: { [RUN_METADATA]: input.id },
    idempotencyKey: `multi-project:${input.id}:context`,
  });
  const result = await create({
    task: input,
    workspace: coordinatorWorkspaceSchema.parse(workspace.current()),
  });
  if ("validationError" in result)
    return validationFailure(paseo, input.id, new Error(result.validationError), workspace.id);
  if ("retryWithNewIdentity" in result)
    return failedLaunch(paseo, input.id, workspace.id, result.error);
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
