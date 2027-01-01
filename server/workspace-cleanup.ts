import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { listTaskAgents } from "./tasks";

type PaseoApi = PluginHandlerContext["paseo"];
type Workspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];

export function isProjectlessDirectory(snapshot: Workspace | null): snapshot is Workspace {
  return Boolean(
    snapshot &&
    snapshot.workspaceKind === "directory" &&
    snapshot.projectId === null &&
    snapshot.projectRootPath === null &&
    !snapshot.project &&
    snapshot.workspaceDirectory &&
    snapshot.gitRuntime?.isPaseoOwnedWorktree !== true,
  );
}

export function archiveFailedProjectlessWorkspace(snapshot: Workspace, paseo: PaseoApi) {
  return archiveEmptyWorkspaces(new Set([snapshot.id]), paseo, {
    requireNoAgents: true,
    projectlessDirectory: snapshot.workspaceDirectory,
  });
}

export async function archiveEmptyWorkspaces(
  workspaceIds: Set<string>,
  paseo: PaseoApi,
  options:
    | { requireNoAgents?: boolean; projectlessDirectory?: never }
    | { requireNoAgents: true; projectlessDirectory: string } = {},
) {
  const errors: string[] = [];
  for (const workspaceId of workspaceIds) {
    let name = workspaceId;
    try {
      const workspace = paseo.workspaces.ref(workspaceId);
      const snapshot = await workspace.refresh();
      if (
        !snapshot ||
        snapshot.internal ||
        snapshot.background ||
        snapshot.archivingAt ||
        snapshot.setupStatus === "running" ||
        snapshot.scripts.some((script) => script.lifecycle === "running")
      )
        continue;
      if (options.projectlessDirectory !== undefined) {
        // Match the exact directory the daemon returned for this launch's managed creation.
        if (
          !isProjectlessDirectory(snapshot) ||
          snapshot.workspaceDirectory !== options.projectlessDirectory
        )
          continue;
        name = snapshot.title || snapshot.name;
      } else {
        // The task archive option can only archive explicitly non-managed Local checkouts.
        if (
          (snapshot.workspaceKind !== "directory" && snapshot.workspaceKind !== "local_checkout") ||
          snapshot.project?.checkout.isPaseoOwnedWorktree !== false ||
          snapshot.gitRuntime?.isPaseoOwnedWorktree === true
        )
          continue;
        name = `${snapshot.projectDisplayName} / ${snapshot.title || snapshot.name}`;
      }
      if ((await workspace.terminals.list()).entries.length) continue;
      // Re-read after agent archival, including hidden agents and every page.
      const agents = await listTaskAgents(paseo, {
        includeInternal: true,
        ...(options.requireNoAgents ? { includeArchived: true } : {}),
      });
      if (
        agents.some(
          (agent) =>
            agent.workspaceId === workspaceId && (options.requireNoAgents || !agent.archivedAt),
        )
      )
        continue;
      const result = await workspace.archive();
      if (result.error || !result.archivedAt)
        throw new Error(result.error || "Workspace archival was not confirmed.");
      // The stock host can report success after a partial teardown; check the active directory.
      if (await workspace.refresh()) throw new Error("The workspace is still active.");
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return errors;
}
