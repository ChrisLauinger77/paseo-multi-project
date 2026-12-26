import { expect, it } from "vitest";
import type { TaskLaunch } from "../shared/contracts";
import { createTaskForm } from "./form";
const project = {
  projectId: "one",
  projectDisplayName: "One",
  projectRootPath: "/one",
  projectKind: "git" as const,
};
function ready() {
  const f = createTaskForm();
  f.setTask("Update tests");
  f.toggleProject(project);
  f.setConfig({ provider: "codex", model: "test" });
  f.setSavedCoordinatorProject(null);
  return f;
}
it("requires a task, selected projects and an agent configuration", async () => {
  const f = createTaskForm();
  let calls = 0;
  expect(
    await f.submit({
      prepare: async () => {
        calls++;
        return { id: "a" };
      },
      launch: async () => {
        throw Error("must not launch");
      },
    }),
  ).toBeNull();
  expect(calls).toBe(0);
});
it("keeps Worktree selection for Git projects and switches to Local for non-Git projects", () => {
  const f = ready();
  f.setIsolation("worktree");
  expect(f.getState().isolation).toBe("worktree");
  f.toggleProject({ ...project, projectId: "notes", projectKind: "non_git" });
  expect(f.getState().isolation).toBe("local");
});
it("starts with the default isolation and keeps the user's choice", () => {
  const f = ready();
  const notes = { ...project, projectId: "notes", projectKind: "non_git" as const };
  f.setDefaultIsolation("worktree");
  expect(f.getState().isolation).toBe("worktree");
  f.toggleProject(notes);
  expect(f.getState().isolation).toBe("local");
  f.toggleProject(notes);
  expect(f.getState().isolation).toBe("worktree");
  f.setIsolation("local");
  f.toggleProject(notes);
  f.toggleProject(notes);
  expect(f.getState().isolation).toBe("local");
});
it("sends the current branch as worktree base only for Worktree tasks", async () => {
  const requests: TaskLaunch[] = [];
  const client = {
    prepare: async () => ({ id: "30beb5e0-a914-400a-9396-ec36defca468" }),
    launch: async (request: TaskLaunch) => {
      requests.push(request);
      return { agentId: "coordinator", workspaceId: "workspace" };
    },
  };
  const f = ready();
  f.setDefaultWorktreeBase("current");
  await f.submit(client);
  expect(requests[0]).not.toHaveProperty("worktreeBase");
  f.setIsolation("worktree");
  await f.submit(client);
  expect(requests[1]).toMatchObject({ isolation: "worktree", worktreeBase: "current" });
  f.setWorktreeBase("default");
  f.setDefaultWorktreeBase("current");
  await f.submit(client);
  expect(requests[2]).not.toHaveProperty("worktreeBase");
});
it("keeps the worktree base of a launch attempt when the default loads before its retry", async () => {
  const f = ready();
  f.setIsolation("worktree");
  const requests: TaskLaunch[] = [];
  const client = {
    prepare: async () => ({ id: "30beb5e0-a914-400a-9396-ec36defca468" }),
    launch: async (request: TaskLaunch) => {
      requests.push(request);
      if (requests.length === 1) throw Error("Disconnected after creation");
      return { agentId: "coordinator", workspaceId: "workspace" };
    },
  };
  expect(await f.submit(client)).toBeNull();
  f.setDefaultWorktreeBase("current");
  await f.submit(client);
  expect(requests[1]).toBe(requests[0]);
});
it("retains inputs and the same request identity after a lost response", async () => {
  const f = ready();
  let calls = 0;
  const requests: unknown[] = [];
  const client = {
    prepare: async () => ({ id: "30beb5e0-a914-400a-9396-ec36defca468" }),
    launch: async (request: unknown) => {
      requests.push(request);
      if (++calls === 1) throw Error("Disconnected after creation");
      return { agentId: "coordinator", workspaceId: "workspace" };
    },
  };
  expect(await f.submit(client)).toBeNull();
  expect(f.getState().error).toBe("Disconnected after creation");
  expect(f.getState().task).toBe("Update tests");
  f.setDefaultIsolation("worktree");
  expect(await f.submit(client)).toEqual({ agentId: "coordinator", workspaceId: "workspace" });
  expect(requests[0]).toBe(requests[1]);
  expect(requests[1]).toMatchObject({ isolation: "local" });
});
it("blocks duplicate submission and edits during pending creation", async () => {
  const f = ready();
  let release!: (value: { agentId: string; workspaceId: string }) => void;
  const promise = new Promise<{ agentId: string; workspaceId: string }>((resolve) => {
    release = resolve;
  });
  const client = { prepare: async () => ({ id: "id" }), launch: async () => promise };
  const pending = f.submit(client);
  f.setTask("Changed");
  expect(await f.submit(client)).toBeNull();
  expect(f.getState().task).toBe("Update tests");
  release({ agentId: "a", workspaceId: "w" });
  await pending;
  expect(f.getState().pending).toBe(false);
});

it("prepares a new identity for unchanged input after each successful launch", async () => {
  const f = ready();
  let preparations = 0;
  const ids: string[] = [];
  const client = {
    prepare: async () => ({ id: `launch-${++preparations}` }),
    launch: async (request: { id: string }) => {
      ids.push(request.id);
      return { agentId: request.id, workspaceId: "workspace" };
    },
  };
  await f.submit(client);
  await f.submit(client);
  expect(preparations).toBe(2);
  expect(ids).toEqual(["launch-1", "launch-2"]);
});

it("drops the retry identity only when the server confirms a definite creation failure", async () => {
  const f = ready();
  let preparations = 0;
  const ids: string[] = [];
  const client = {
    prepare: async () => ({ id: `launch-${++preparations}` }),
    launch: async (request: { id: string }) => {
      ids.push(request.id);
      if (ids.length === 1)
        return {
          error: "Provider startup failed",
          workspaceId: "old",
          retryWithNewIdentity: true as const,
        };
      return { agentId: "coordinator", workspaceId: "new" };
    },
  };
  expect(await f.submit(client)).toBeNull();
  expect(f.getState().error).toBe("Provider startup failed");
  expect(await f.submit(client)).toEqual({ agentId: "coordinator", workspaceId: "new" });
  expect(ids).toEqual(["launch-1", "launch-2"]);
});

it("allows choosing Worktree before selecting Git projects", () => {
  const f = createTaskForm();
  f.setIsolation("worktree");
  f.toggleProject(project);
  expect(f.getState().isolation).toBe("worktree");
});

it("retains attachment references and reuses them on a failed launch retry", async () => {
  const f = ready();
  const attachment = {
    id: "2512d7de-1da4-4b5c-8477-d778a0ee84ce",
    fileName: "requirements.md",
    mimeType: "text/markdown",
    size: 12,
  };
  f.setAttachments([attachment]);
  const requests: unknown[] = [];
  let calls = 0;
  const client = {
    prepare: async () => ({ id: "30beb5e0-a914-400a-9396-ec36defca468" }),
    launch: async (request: unknown) => {
      requests.push(request);
      if (++calls === 1) throw new Error("Connection lost");
      return { agentId: "coordinator", workspaceId: "workspace" };
    },
  };
  await f.submit(client);
  expect(f.getState().attachments).toEqual([attachment]);
  await f.submit(client);
  expect(requests[0]).toBe(requests[1]);
  expect(requests[0]).toMatchObject({ attachments: [attachment] });
});

it("blocks launch while attachments upload or have an unresolved error", async () => {
  const f = ready();
  const client = {
    prepare: async () => {
      throw new Error("must not prepare");
    },
    launch: async () => {
      throw new Error("must not launch");
    },
  };
  f.setAttachmentStatus(true);
  expect(await f.submit(client)).toBeNull();
  f.setAttachmentStatus(false, "Could not upload requirements.md");
  expect(await f.submit(client)).toBeNull();
  f.setAttachments([]);
  expect(f.getState().attachmentError).toBeNull();
});

const coordinatorHome = {
  ...project,
  projectId: "home",
  projectRootPath: "/home",
  projectKind: "non_git" as const,
};
function recorder(failures = 0) {
  const requests: TaskLaunch[] = [];
  let preparations = 0;
  return {
    requests,
    client: {
      prepare: async () => ({ id: `launch-${++preparations}` }),
      launch: async (request: TaskLaunch) => {
        requests.push(request);
        if (requests.length <= failures) throw new Error("Response lost");
        return { agentId: "coordinator", workspaceId: "workspace" };
      },
    },
  };
}

it("leaves the coordinator project out of the launch when the setting is unset", async () => {
  const f = ready();
  const { client, requests } = recorder();
  await f.submit(client);
  expect(requests[0]).not.toHaveProperty("coordinatorProject");
});

it("sends the coordinator project without selecting it or limiting isolation", async () => {
  const f = ready();
  f.setIsolation("worktree");
  f.setSavedCoordinatorProject(coordinatorHome);
  expect(f.getState()).toMatchObject({
    isolation: "worktree",
    projects: [project],
    coordinatorProject: coordinatorHome,
    coordinatorSettingChanged: false,
  });
  const { client, requests } = recorder();
  await f.submit(client);
  expect(requests[0]).toMatchObject({
    coordinatorProject: coordinatorHome,
    projects: [project],
    isolation: "worktree",
  });
});

it("does not launch before the coordinator project setting is known", async () => {
  const f = createTaskForm();
  f.setTask("Update tests");
  f.toggleProject(project);
  f.setConfig({ provider: "codex", model: "test" });
  const { client, requests } = recorder();
  expect(await f.submit(client)).toBeNull();
  expect(requests).toEqual([]);
  f.setSavedCoordinatorProject(coordinatorHome);
  await f.submit(client);
  expect(requests[0]).toMatchObject({ coordinatorProject: coordinatorHome });
});

it.each([
  ["set", null, coordinatorHome],
  ["cleared", coordinatorHome, null],
])(
  "keeps a retry unchanged when the setting is %s after an attempt",
  async (_name, first, next) => {
    const f = ready();
    f.setSavedCoordinatorProject(first);
    const { client, requests } = recorder(2);
    await f.submit(client);
    f.setSavedCoordinatorProject(next);
    expect(f.getState()).toMatchObject({
      coordinatorProject: first,
      coordinatorSettingChanged: true,
    });
    await f.submit(client);
    expect(requests[1]).toBe(requests[0]);

    // Different input is a new launch, and restoring the input is the same retry again.
    f.setTask("Another task");
    expect(f.getState().coordinatorProject).toEqual(next);
    f.setTask("Update tests");
    expect(f.getState().coordinatorProject).toEqual(first);

    f.adoptCoordinatorSetting();
    expect(f.getState()).toMatchObject({
      coordinatorProject: next,
      coordinatorSettingChanged: false,
    });
    await f.submit(client);
    expect(requests[2]!.id).not.toBe(requests[0]!.id);
    expect(requests[2]!.coordinatorProject).toEqual(next ?? undefined);
  },
);

it("blocks a new launch when a loaded setting becomes unreadable, but not an unchanged retry", async () => {
  const f = ready();
  f.setSavedCoordinatorProject(coordinatorHome);
  const { client, requests } = recorder(1);
  f.setSavedCoordinatorProject(undefined);
  expect(await f.submit(client)).toBeNull();
  expect(requests).toEqual([]);
  f.setSavedCoordinatorProject(coordinatorHome);
  await f.submit(client);
  f.setSavedCoordinatorProject(undefined);
  f.setTask("Another task");
  expect(f.getState().coordinatorProject).toBeUndefined();
  f.setTask("Update tests");
  await f.submit(client);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
});

it("uses the setting that loaded during a launch only for the next task", async () => {
  const f = ready();
  const requests: TaskLaunch[] = [];
  const client = {
    prepare: async () => {
      const shown = f.getState().coordinatorProject;
      f.setSavedCoordinatorProject(coordinatorHome);
      // The form keeps showing where the launch in progress will start.
      expect(f.getState().coordinatorProject).toEqual(shown);
      return { id: `launch-${requests.length}` };
    },
    launch: async (request: TaskLaunch) => {
      requests.push(request);
      return { agentId: "coordinator", workspaceId: "workspace" };
    },
  };
  await f.submit(client);
  expect(requests[0]).not.toHaveProperty("coordinatorProject");
  await f.submit(client);
  expect(requests[1]).toMatchObject({ coordinatorProject: coordinatorHome });
});
