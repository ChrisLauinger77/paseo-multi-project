import { RUN_METADATA } from "../shared/contracts";
import { listTaskAgents, type TaskApi } from "./agents";

type Workspace = Awaited<ReturnType<TaskApi["workspaces"]["list"]>>["entries"][number];

export function isLaunchWorkspace(snapshot: Workspace, runId: string) {
  return (
    snapshot.projectId === null &&
    !snapshot.project &&
    snapshot.workspaceKind === "directory" &&
    snapshot.metadata?.[RUN_METADATA] === runId
  );
}

export async function archiveEmptyWorkspaces(
  workspaceIds: Set<string>,
  paseo: TaskApi,
  coordinator: { workspaceId: string | null; runId: string; failedLaunch?: boolean },
) {
  const errors: string[] = [];
  for (const workspaceId of workspaceIds) {
    let name = workspaceId;
    try {
      const workspace = paseo.workspaces.ref(workspaceId);
      const snapshot = await workspace.refresh();
      if (!snapshot || snapshot.id !== workspaceId) continue;
      const ownDirectory =
        coordinator.workspaceId === workspaceId && isLaunchWorkspace(snapshot, coordinator.runId);
      const local =
        !coordinator.failedLaunch &&
        snapshot.projectId &&
        (snapshot.workspaceKind === "directory" || snapshot.workspaceKind === "local_checkout") &&
        snapshot.project?.checkout.isPaseoOwnedWorktree === false;
      if (
        (!ownDirectory && !local) ||
        snapshot.gitRuntime?.isPaseoOwnedWorktree === true ||
        snapshot.internal ||
        snapshot.background ||
        snapshot.archivingAt ||
        snapshot.setupStatus === "running" ||
        snapshot.scripts.some((script) => script.lifecycle === "running")
      )
        continue;
      name = `${snapshot.projectDisplayName ?? "No project"} / ${snapshot.title || snapshot.name}`;
      if ((await workspace.terminals.list()).entries.length) continue;
      // Re-read after agent archival, including hidden agents and every page.
      const agents = await listTaskAgents(paseo, {
        includeInternal: true,
        includeArchived: coordinator.failedLaunch,
      });
      if (
        agents.some(
          (agent) =>
            agent.workspaceId === workspaceId && (coordinator.failedLaunch || !agent.archivedAt),
        )
      )
        continue;
      // Never force removal. Paseo checks for files and uses an empty-directory
      // removal operation even if a file appears during archival.
      const result = await workspace.archive();
      if (result.warnings?.length) {
        if (ownDirectory && result.warnings.every((w) => w.code === "directory.not_empty"))
          continue;
        throw new Error(result.warnings.map((w) => w.message).join(" "));
      }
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
