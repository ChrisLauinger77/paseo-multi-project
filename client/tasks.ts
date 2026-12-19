import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  launchSchema,
  type TaskLaunch,
  type TaskLaunchResult,
  type LaunchFiles,
} from "../shared/contracts";
import { buildOrchestrationPrompt } from "../shared/prompt";

export type TaskApi = Pick<PluginPaseoApi, "workspaces" | "agents">;
type PaseoAgent = Awaited<ReturnType<TaskApi["agents"]["list"]>>["entries"][number]["agent"];
export type TaskSummary = Awaited<ReturnType<typeof listTasks>>["tasks"][number];

function deriveTitle(task: string) {
  return task.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ").slice(0, 60);
}

// The app SDK opts into No project workspaces. Paseo 0.22.0's server plugin SDK
// cannot see them or their agents, even when it initiates the creation.
export async function launchTask(
  raw: TaskLaunch,
  paseo: TaskApi,
  validate: (input: TaskLaunch) => Promise<LaunchFiles>,
): Promise<TaskLaunchResult> {
  const input = launchSchema.parse(raw);
  const { attachments, images } = await validate(input);
  const agentConfig = {
    ...input.config,
    provider: `${input.config.provider}/${input.config.model}`,
  };
  // Both operations use daemon-owned idempotency; a lost RPC response can be retried unchanged.
  const title = deriveTitle(input.task);
  const workspace = await paseo.workspaces.create({
    source: { kind: "managed_directory" },
    title,
    idempotencyKey: `multi-project:${input.id}:context`,
  });
  let failedBeforeRegistration = false;
  try {
    const coordinator = await workspace.agents.create({
      onEvent: (snapshot) => {
        failedBeforeRegistration =
          snapshot.phase === "failed" &&
          snapshot.outcomeUnknown === false &&
          snapshot.failedStage === "agent" &&
          !snapshot.agent;
      },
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
    // Missing progress, lost responses and partially created agents remain ambiguous.
    if (!failedBeforeRegistration) throw error;
    // Paseo owns this directory. Local workspace cleanup must never archive it.
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
      retryWithNewIdentity: true as const,
    };
  }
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
export async function listTaskAgents(
  paseo: TaskApi,
  filter?: { includeArchived?: boolean; includeInternal?: boolean },
) {
  const agents: PaseoAgent[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({
      includeBackground: true,
      ...(filter ? { filter } : {}),
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    agents.push(...page.entries.map((e) => e.agent));
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return agents;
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
