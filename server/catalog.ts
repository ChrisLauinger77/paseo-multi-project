import { homedir } from "node:os";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
type PaseoApi = PluginHandlerContext["paseo"];
import type { RpcInput } from "@getpaseo/plugin";
import { featuresRpc } from "../shared/contracts";
import { catalogProviders } from "../shared/catalog";
import { listProjects } from "./projects";

export async function readProviders(paseo: PaseoApi) {
  return { providers: catalogProviders(await paseo.providers.waitForReady()) };
}
export async function readCatalog(paseo: PaseoApi) {
  const [projects, { providers }] = await Promise.all([listProjects(paseo), readProviders(paseo)]);
  return { projects, providers };
}
export async function readFeatures(input: RpcInput<typeof featuresRpc>, paseo: PaseoApi) {
  const result = await paseo.providers.listFeatures({
    ...input.config,
    provider: `${input.config.provider}/${input.config.model}`,
    cwd: input.cwd ?? homedir(),
  });
  if (result.error) throw new Error(result.error);
  return { features: result.features || [] };
}
