import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { CreationSnapshot } from "@getpaseo/protocol/messages";
type PaseoApi = PluginHandlerContext["paseo"];
type PaseoAgent = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  launchSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { buildOrchestrationPrompt } from "../shared/prompt";
import { AttachmentStore, isVisionImage } from "./attachments";
import { listProjects, validateCoordinatorProject, validateTargets } from "./projects";
import { archiveEmptyWorkspaces } from "./workspace-cleanup";

export function deriveTitle(task: string) {
  return task.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ").slice(0, 60);
}

export async function launchTask(raw: TaskLaunch, paseo: PaseoApi, store = new AttachmentStore()) {
  const input = launchSchema.parse(raw);
  const registered = await listProjects(paseo);
  const targets = validateTargets(input.projects, registered, input.isolation);
  const home = input.coordinatorProject
    ? validateCoordinatorProject(input.coordinatorProject, registered)
    : targets[0]!;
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
  const snapshot = await paseo.providers.waitForReady({ cwd: home.projectRootPath });
  const provider = snapshot.entries.find((p) => p.provider === input.config.provider);
  if (!provider?.enabled || provider.status !== "ready")
    throw new Error(provider?.error || "The selected provider is not ready on this host.");
  if (!provider.models?.some((m) => m.id === input.config.model && m.isSelectable !== false))
    throw new Error("The selected model is no longer available. Refresh the provider catalog.");
  const agentConfig = {
    ...input.config,
    provider: `${input.config.provider}/${input.config.model}`,
  };
  const features = await paseo.providers.listFeatures({
    ...agentConfig,
    cwd: home.projectRootPath,
  });
  if (features.error) throw new Error(features.error);
  const files = await store.resolve(input.attachments || []);
  const attachments = files.map(({ bytes: _bytes, ...file }) => file);
  // Both operations use daemon-owned idempotency; a lost RPC response can be retried unchanged.
  const context = {
    source: { kind: "directory" as const, path: home.projectRootPath, projectId: home.projectId },
    idempotencyKey: `multi-project:${input.id}:context`,
  };
  const workspace = await paseo.workspaces
    .create({ ...context, title: deriveTitle(input.task) })
    .catch((error: unknown) => {
      // Plugin versions before 0.3.0 sent no title. The daemon rejects a different payload for a
      // used key before creating anything, so repeat their request to resume that launch.
      if (!String(error).includes("workspace_request_key_conflict")) throw error;
      return paseo.workspaces.create(context);
    });
  let creation: CreationSnapshot | undefined;
  try {
    const createCoordinator = (runId?: string) =>
      workspace.agents.create({
        onEvent: (snapshot) => {
          creation = snapshot;
        },
        config: agentConfig,
        title: deriveTitle(input.task),
        attachments: attachments.map((file) => ({ type: "uploaded_file" as const, ...file })),
        images: files
          .filter((file) => isVisionImage(file.mimeType))
          .map((file) => ({ data: file.bytes.toString("base64"), mimeType: file.mimeType })),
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
          worktreeBase: input.worktreeBase,
          agent: input.config,
          attachments,
          runId,
        }),
      });
    const coordinator = await createCoordinator(input.id).catch((error: unknown) => {
      // Replaying a pre-naming Worktree launch requires its original prompt and key.
      if (input.isolation !== "worktree" || !String(error).includes("agent_request_key_conflict"))
        throw error;
      creation = undefined;
      return createCoordinator();
    });
    return { agentId: coordinator.id, workspaceId: workspace.id };
  } catch (error) {
    // Only an explicit daemon failure before registration permits a new identity.
    // Missing progress, lost responses and partially created agents remain ambiguous.
    if (
      creation?.phase !== "failed" ||
      creation.outcomeUnknown !== false ||
      creation.failedStage !== "agent" ||
      creation.agent
    )
      throw error;
    const cleanupErrors = await archiveEmptyWorkspaces(new Set([workspace.id]), paseo, {
      requireNoAgents: true,
    });
    const message = error instanceof Error ? error.message : String(error);
    return {
      error: cleanupErrors.length
        ? `${message} Workspace cleanup: ${cleanupErrors.join("; ")}`
        : message,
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
  paseo: PaseoApi,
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

export async function listTasks(paseo: PaseoApi) {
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
