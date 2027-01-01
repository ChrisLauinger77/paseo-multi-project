import { describe, expect, it } from "vitest";
import { validateCoordinatorProject, validateTargets } from "./projects";
import { launchSchema, type TaskProject } from "../shared/contracts";
import { agentDefaults } from "../shared/agent-defaults";
import { sortProjects } from "../shared/projects";
const git: TaskProject = {
  projectId: "git",
  projectDisplayName: "Repository",
  projectRootPath: "/repo",
  projectKind: "git",
};
const notes: TaskProject = {
  projectId: "notes",
  projectDisplayName: "Notes",
  projectRootPath: "/notes",
  projectKind: "non_git",
};
describe("registered target validation", () => {
  it("keeps only the user's selected registered projects in selection order", () => {
    expect(validateTargets([notes, git], [git, notes], "local")).toEqual([notes, git]);
  });
  it("refuses removed and changed projects before creation", () => {
    expect(() => validateTargets([git], [], "local")).toThrow("no longer registered");
    expect(() =>
      validateTargets([git], [{ ...git, projectRootPath: "/changed" }], "local"),
    ).toThrow("changed");
  });
  it("never falls back from Worktree to Local for a non-Git target", () => {
    expect(() => validateTargets([git, notes], [git, notes], "worktree")).toThrow(
      "every selected project",
    );
    expect(validateTargets([git], [git, notes], "worktree")).toEqual([git]);
  });
});

describe("coordinator project", () => {
  it("accepts a registered project of any kind, also after a rename", () => {
    const renamed = { ...notes, projectCustomName: "Renamed" };
    expect(validateCoordinatorProject(notes, [git, renamed])).toEqual(notes);
  });
  it("names a removed or changed project instead of falling back", () => {
    expect(() => validateCoordinatorProject(notes, [git])).toThrow(
      "Coordinator project Notes is no longer registered",
    );
    for (const change of [{ projectRootPath: "/moved" }, { projectKind: "git" as const }])
      expect(() => validateCoordinatorProject(notes, [{ ...notes, ...change }])).toThrow(
        "Coordinator project Notes changed",
      );
  });
  it("reads version 1 settings saved without the newer fields", () => {
    const old = { providers: { codex: { model: "test" } }, isolation: "worktree" };
    const saved = { ...old, worktreeBase: "default", archiveEmptyWorkspaces: false };
    expect(agentDefaults.version).toBe(1);
    expect(agentDefaults.schema.parse(old)).toEqual(saved);
    expect(agentDefaults.schema.parse({ ...saved, coordinatorProject: notes })).toEqual({
      ...saved,
      coordinatorProject: notes,
    });
  });
});

it("preserves the task text verbatim while rejecting blank tasks", () => {
  const request = {
    id: "30beb5e0-a914-400a-9396-ec36defca468",
    task: "  Inspect the project.\n\n",
    projects: [git],
    isolation: "local",
    config: { provider: "codex", model: "test" },
  };
  expect(launchSchema.parse(request).task).toBe(request.task);
  expect(launchSchema.safeParse({ ...request, task: " \n " }).success).toBe(false);
});

it("sorts projects by shown name, ignoring case and comparing numbers naturally", () => {
  const project = (projectId: string, name: string, path = `/${projectId}`, custom?: string) => ({
    ...git,
    projectId,
    projectDisplayName: name,
    projectCustomName: custom ?? null,
    projectRootPath: path,
  });
  const projects = [
    project("a", "zeta"),
    project("b", "app10"),
    project("c", "App2"),
    project("d", "zzz", "/d", "Beta"),
    project("e", "app2", "/aaa"),
    project("f", "alpha"),
  ];
  expect(sortProjects(projects).map((p) => p.projectId)).toEqual(["f", "e", "c", "b", "d", "a"]);
  expect(projects[0]!.projectId).toBe("a");
});
