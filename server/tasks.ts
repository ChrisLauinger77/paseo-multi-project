import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginHookPayload } from "@getpaseo/plugin/server";
import {
  TASK_LABEL,
  deriveTitle,
  PLUGIN_LABEL,
  INPUT_LABEL,
  RUN_METADATA,
  SUBMISSION_PREFIX,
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

// Only rejected calls without a terminal event enter this grace period.
// A call still awaiting the daemon has no deadline.
const UNKNOWN_GRACE_MS = 5 * 60 * 1000;
const DIRECTORY_METADATA = "multi-project.coordinator-directory";

// Paseo resolves the actual cwd from the active workspace before this hook.
// Reject any discrepancy before the provider opens a session.
export async function verifyCoordinatorDirectory({
  request,
}: PluginHookPayload<"agent.create.before">) {
  const claimed = request.metadata?.[DIRECTORY_METADATA];
  if (claimed !== undefined && (!request.workspaceId || request.config.cwd !== claimed))
    throw new Error("Coordinator directory does not match the host workspace.");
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
  type Workspace = NonNullable<typeof current>;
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
): Promise<CoordinatorResult> {
  const workspace = await coordinatorWorkspace(snapshot, task.id, paseo);
  // Each invocation owns one key. A failed recheck must never clear a
  // concurrent submission. The merged patch also fences out late requests.
  const submission = SUBMISSION_PREFIX + randomUUID();
  await workspace.setMetadata({ [submission]: true });
  const metadata = workspace.current()?.metadata;
  if (
    metadata?.[RUN_METADATA] !== task.id ||
    metadata[submission] !== true ||
    metadata[CANCELLED_METADATA]
  ) {
    await workspace.setMetadata({ [submission]: null });
    if (metadata?.[RUN_METADATA] === task.id && metadata[CANCELLED_METADATA])
      return {
        workspaceId: workspace.id,
        cancelled: true,
        error: "This launch was cancelled. Start the task again.",
      };
    throw new Error("Workspace unavailable for coordinator creation.");
  }
  const title = deriveTitle(task.task);
  let checked;
  try {
    checked = await checkLaunch(task, paseo, store);
  } catch (error) {
    await workspace.setMetadata({ [submission]: null });
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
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
  let terminal = false;
  let coordinator;
  try {
    coordinator = await workspace.agents.create({
      onEvent: (snapshot) => {
        terminal = snapshot.phase === "completed" || snapshot.phase === "failed";
        failedBeforeRegistration =
          snapshot.phase === "failed" &&
          snapshot.outcomeUnknown === false &&
          snapshot.failedStage === "agent" &&
          !snapshot.agent;
      },
      agentId: input.id,
      metadata: { [DIRECTORY_METADATA]: snapshot.workspaceDirectory },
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
  } catch (error) {
    // A terminal daemon event ends this invocation, even when the outcome
    // needs reconciliation. A transport failure can precede registration.
    await workspace.setMetadata({
      [submission]: terminal ? null : Date.now() + UNKNOWN_GRACE_MS,
      // Close admission in the same patch, even if the app loses this reply.
      ...(failedBeforeRegistration ? { [CANCELLED_METADATA]: true } : {}),
    });
    if (!failedBeforeRegistration) throw error;
    return {
      error: error instanceof Error ? error.message : String(error),
      workspaceId: workspace.id,
      cancelled: true,
    };
  }
  await workspace.setMetadata({ [submission]: null });
  return { agentId: coordinator.id, workspaceId: workspace.id };
}
