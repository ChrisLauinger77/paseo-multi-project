import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  TASK_LABEL,
  PLUGIN_LABEL,
  INPUT_LABEL,
  RUN_METADATA,
  type CoordinatorRequest,
  type TaskLaunchResult,
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  launchSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { AttachmentStore, isVisionImage } from "./attachments";
import { listProjects, validateTargets } from "./projects";
import { buildOrchestrationPrompt } from "../shared/prompt";
import { readFeatures } from "./catalog";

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

export async function createCoordinator(
  { task, workspace: snapshot }: CoordinatorRequest,
  paseo: PluginHandlerContext["paseo"],
  store: AttachmentStore,
): Promise<TaskLaunchResult> {
  if (snapshot.metadata[RUN_METADATA] !== task.id)
    throw new Error("Workspace does not match this launch.");
  // The server plugin directory hides No project workspaces, but the SDK accepts
  // an existing snapshot. Paseo resolves the active workspace by ID at creation.
  const workspace = paseo.workspaces.ref(snapshot);
  const title = snapshot.title;
  let checked;
  try {
    checked = await checkLaunch(task, paseo, store);
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
      retryWithNewIdentity: true,
    };
  }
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
    const coordinator = await workspace.agents.create({
      onEvent: (snapshot) => {
        failedBeforeRegistration =
          snapshot.phase === "failed" &&
          snapshot.outcomeUnknown === false &&
          snapshot.failedStage === "agent" &&
          !snapshot.agent;
      },
      agentId: input.id,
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
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
      retryWithNewIdentity: true as const,
    };
  }
}
