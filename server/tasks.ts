import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { CreationSnapshot } from "@getpaseo/protocol/messages";
import { homedir } from "node:os";
type PaseoApi = PluginHandlerContext["paseo"];
type PaseoAgent = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  NO_PROJECT,
  launchSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { buildOrchestrationPrompt } from "../shared/prompt";
import { AttachmentStore, isVisionImage } from "./attachments";
import { listProjects, validateCoordinatorProject, validateTargets } from "./projects";
import {
  archiveEmptyWorkspaces,
  archiveFailedProjectlessWorkspace,
  isProjectlessDirectory,
} from "./workspace-cleanup";

export function deriveTitle(task: string) {
  return task.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ").slice(0, 60);
}

export async function launchTask(raw: TaskLaunch, paseo: PaseoApi, store = new AttachmentStore()) {
  const input = launchSchema.parse(raw);
  const registered = await listProjects(paseo);
  const targets = validateTargets(input.projects, registered, input.isolation);
  const selected = input.coordinatorProject;
  const home =
    selected === NO_PROJECT
      ? null
      : selected
        ? validateCoordinatorProject(selected, registered)
        : targets[0]!;
  const cwd = home?.projectRootPath ?? homedir();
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
  const snapshot = await paseo.providers.waitForReady({ cwd });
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
    cwd,
  });
  if (features.error) throw new Error(features.error);
  const files = await store.resolve(input.attachments || []);
  const attachments = files.map(({ bytes: _bytes, ...file }) => file);
  const title = deriveTitle(input.task);
  const workspaceKey = `multi-project:${input.id}:context`;
  const coordinatorOptions = (runId?: string, legacyDispatch = false) => ({
    config: agentConfig,
    title,
    attachments: attachments.map((file) => ({ type: "uploaded_file" as const, ...file })),
    images: files
      .filter((file) => isVisionImage(file.mimeType))
      .map((file) => ({ data: file.bytes.toString("base64"), mimeType: file.mimeType })),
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
      legacyDispatch,
    }),
  });
  if (!home) {
    // One daemon receipt covers both resources. A standalone agent request can fail at its
    // directory check before replaying creation progress once the workspace is archived.
    // Keep prompt data out of workspace creation, where Paseo uses it for automatic naming.
    const { prompt, attachments, images, ...agent } = coordinatorOptions(input.id);
    let creation: CreationSnapshot | undefined;
    let workspaceId: string;
    try {
      const workspace = await paseo.workspaces.create({
        source: { kind: "managed_directory" },
        title,
        idempotencyKey: workspaceKey,
        agent: { ...agent, cwd: "", agentId: input.id },
        onEvent: (snapshot) => {
          creation = snapshot;
        },
      });
      if (!isProjectlessDirectory(workspace.current())) {
        throw new Error("Paseo did not return a managed directory for the No project coordinator.");
      }
      workspaceId = workspace.id;
    } catch (error) {
      const workspace = creation?.workspace ?? null;
      if (!isDefiniteAgentFailure(creation) || !isProjectlessDirectory(workspace)) throw error;
      return launchFailure(
        error,
        workspace.id,
        await archiveFailedProjectlessWorkspace(workspace, paseo),
      );
    }
    const coordinator = paseo.agents.ref(input.id);
    try {
      // Reuse the same receipt: Paseo may have dispatched the prompt before a send failed.
      const options = { messageId: input.id, attachments, images };
      await coordinator.send(prompt, options).catch((error: unknown) => {
        if (!isAgentRequestKeyConflict(error)) throw error;
        return coordinator.send(coordinatorOptions(input.id, true).prompt, options);
      });
    } catch (error) {
      const current = (await coordinator.refresh().catch(() => null))?.agent;
      // The send API exposes this daemon receipt code as the entire error message.
      const outcomeUnknown =
        error instanceof Error && error.message === "agent_request_outcome_unknown";
      if (
        !current ||
        current.workspaceId !== workspaceId ||
        current.archivedAt ||
        (!outcomeUnknown && current.status !== "error")
      )
        throw error;
    }
    return { workspaceId, agentId: input.id };
  }

  const context = {
    source: { kind: "directory" as const, path: home.projectRootPath, projectId: home.projectId },
    idempotencyKey: workspaceKey,
  };
  const workspace = await paseo.workspaces.create({ ...context, title }).catch((error: unknown) => {
    // Plugin versions before 0.3.0 sent no title. The daemon rejects a different payload for a
    // used key before creating anything, so repeat their request to resume that launch.
    if (!String(error).includes("workspace_request_key_conflict")) throw error;
    return paseo.workspaces.create(context);
  });
  let creation: CreationSnapshot | undefined;
  try {
    const createCoordinator = (runId?: string, legacyDispatch = false) =>
      workspace.agents.create({
        ...coordinatorOptions(runId, legacyDispatch),
        idempotencyKey: `multi-project:${input.id}:coordinator`,
        onEvent: (snapshot) => {
          creation = snapshot;
        },
      });
    const coordinator = await createCoordinator(input.id).catch((error: unknown) => {
      // Replaying a launch from before the follow-up instructions requires its original prompt.
      if (!isAgentRequestKeyConflict(error)) throw error;
      creation = undefined;
      return createCoordinator(input.id, true).catch((legacyError: unknown) => {
        // Older Worktree launches also predate workspace naming.
        if (input.isolation !== "worktree" || !isAgentRequestKeyConflict(legacyError))
          throw legacyError;
        creation = undefined;
        return createCoordinator(undefined, true);
      });
    });
    return { agentId: coordinator.id, workspaceId: workspace.id };
  } catch (error) {
    if (!isDefiniteAgentFailure(creation)) throw error;
    const cleanupErrors = await archiveEmptyWorkspaces(new Set([workspace.id]), paseo, {
      requireNoAgents: true,
    });
    return launchFailure(error, workspace.id, cleanupErrors);
  }
}

function isAgentRequestKeyConflict(error: unknown) {
  return String(error).includes("agent_request_key_conflict");
}

function isDefiniteAgentFailure(creation: CreationSnapshot | undefined) {
  return (
    creation?.phase === "failed" &&
    creation.outcomeUnknown === false &&
    creation.failedStage === "agent" &&
    !creation.agent
  );
}

function launchFailure(error: unknown, workspaceId: string, cleanupErrors: string[]) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    error: cleanupErrors.length
      ? `${message} Workspace cleanup: ${cleanupErrors.join("; ")}`
      : message,
    workspaceId,
    retryWithNewIdentity: true as const,
  };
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
