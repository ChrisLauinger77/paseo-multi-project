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
