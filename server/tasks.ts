import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  DISCOVERY_TOOL,
  ATTACHMENTS_TOOL,
  launchSchema,
  type TaskLaunch,
} from "../shared/contracts";
import { AttachmentStore, isVisionImage } from "./attachments";
import { listProjects, validateTargets } from "./projects";
import { readFeatures } from "./catalog";

export async function validateLaunch(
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
  const attachments = files.map(({ bytes: _bytes, ...file }) => file);
  return {
    attachments,
    images: files
      .filter((file) => isVisionImage(file.mimeType))
      .map((file) => ({ data: file.bytes.toString("base64"), mimeType: file.mimeType })),
  };
}
