import type { TaskProject } from "./contracts";

type NamedProject = {
  projectId: string;
  projectDisplayName: string;
  projectCustomName?: string | null;
  projectRootPath: string;
};

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** The name Paseo shows for a project: its custom name, else its display name. */
export function projectName(project: NamedProject) {
  return project.projectCustomName || project.projectDisplayName;
}

/** Orders projects by shown name (case-insensitive, natural numbers), then path and ID. */
export function sortProjects<T extends NamedProject>(projects: readonly T[]): T[] {
  return [...projects].sort(
    (a, b) =>
      collator.compare(projectName(a), projectName(b)) ||
      collator.compare(a.projectRootPath, b.projectRootPath) ||
      (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0),
  );
}

/** Compares a saved or selected project with the current registry. */
export function projectIssue(target: TaskProject, current: readonly TaskProject[]) {
  const project = current.find((p) => p.projectId === target.projectId);
  if (!project) return "missing";
  return project.projectRootPath !== target.projectRootPath ||
    project.projectKind !== target.projectKind
    ? "changed"
    : null;
}

export function coordinatorProjectError(target: TaskProject, current: readonly TaskProject[]) {
  const issue = projectIssue(target, current);
  if (!issue) return null;
  return issue === "missing"
    ? `Coordinator project ${projectName(target)} is no longer registered. Choose another one in Agent defaults.`
    : `Coordinator project ${projectName(target)} changed. Select it again in Agent defaults.`;
}
