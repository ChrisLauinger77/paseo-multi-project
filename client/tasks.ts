import { listTaskAgents, type TaskApi, type PaseoAgent } from "./agents";
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  launchSchema,
  type TaskLaunch,
  type TaskLaunchResult,
  RUN_METADATA,
  coordinatorWorkspaceSchema,
  type CoordinatorRequest,
} from "../shared/contracts";
import { archiveEmptyWorkspaces } from "./workspace-cleanup";

export type TaskSummary = Awaited<ReturnType<typeof listTasks>>["tasks"][number];

function deriveTitle(task: string) {
  return task.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ").slice(0, 60);
}

// The app SDK opts into No project workspaces. Paseo 0.22.0's server plugin SDK
// cannot see them or their agents, even when it initiates the creation.
export async function launchTask(
  raw: TaskLaunch,
  paseo: TaskApi,
  validate: (input: TaskLaunch) => Promise<unknown>,
  create: (input: CoordinatorRequest) => Promise<TaskLaunchResult>,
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
  await validate(input);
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
  if ("retryWithNewIdentity" in result) {
    const errors = await archiveEmptyWorkspaces(new Set([workspace.id]), paseo, {
      workspaceId: workspace.id,
      runId: input.id,
      failedLaunch: true,
    });
    if (errors.length)
      return { ...result, error: result.error + " Workspace cleanup: " + errors.join("; ") };
  }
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
