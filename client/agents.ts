import type { PluginPaseoApi } from "@getpaseo/plugin/client";
export type TaskApi = Pick<PluginPaseoApi, "workspaces" | "agents">;
export type PaseoAgent = Awaited<ReturnType<TaskApi["agents"]["list"]>>["entries"][number]["agent"];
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
