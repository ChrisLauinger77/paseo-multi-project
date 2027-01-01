import { readdir } from "node:fs/promises";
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

async function isEmptyDirectory(directory: string) {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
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
  options: { requireNoAgents?: boolean; projectlessDirectory?: string } = {},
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
      // Only the coordinator's own managed directory qualifies, never another projectless one.
      const projectless =
        isProjectlessDirectory(snapshot) &&
        snapshot.workspaceDirectory === options.projectlessDirectory;
      if (projectless) {
        name = snapshot.title || snapshot.name;
      } else {
        // A failed No project launch has no other candidate.
        if (options.requireNoAgents && options.projectlessDirectory !== undefined) continue;
        // Otherwise only explicitly non-managed Local checkouts can be archived.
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
      // Archival removes a managed directory. Stock Paseo skips its own content check for some
      // connections, which would hide the workspace while its files stay on disk.
      if (projectless && !(await isEmptyDirectory(snapshot.workspaceDirectory)))
        throw new Error("The workspace was kept because its folder contains files.");
      const result = await workspace.archive();
      if (result.error || !result.archivedAt)
        throw new Error(result.error || "Workspace archival was not confirmed.");
      // The stock host can report success after a partial teardown; check the active directory.
      if (await workspace.refresh()) throw new Error("The workspace is still active.");
      // The record can be archived while its directory stays, such as after a late file write.
      // The SDK returns this protocol field, but its result type does not declare it.
      const { directoryLeftBehind } = result as typeof result & {
        directoryLeftBehind?: { path: string; reason: string };
      };
      if (directoryLeftBehind)
        throw new Error(
          `The workspace was archived, but its folder remains at ${directoryLeftBehind.path}. ${directoryLeftBehind.reason}`,
        );
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return errors;
}
