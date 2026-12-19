import { expect, it } from "vitest";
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
  expect(f.getState().canRetry).toBe(true);
  expect(f.getState().task).toBe("Update tests");
  expect(await f.submit(client)).toEqual({ agentId: "coordinator", workspaceId: "workspace" });
  expect(requests[0]).toBe(requests[1]);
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
  expect(f.getState().canRetry).toBe(false);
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

it("ignores a late result after Stop waiting and checks the same run again", async () => {
  const form = ready();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let preparations = 0;
  let checks = 0;
  const client = {
    prepare: async () => ({ id: String(++preparations) }),
    launch: async ({ id }: { id: string }, keepWaiting: () => boolean) => {
      if (++checks === 1) {
        expect(keepWaiting()).toBe(true);
        await gate;
        expect(keepWaiting()).toBe(false);
      }
      return { agentId: id, workspaceId: "workspace" };
    },
  };
  const first = form.submit(client);
  await Promise.resolve();
  expect(form.getState()).toMatchObject({ pending: true, waiting: true, error: null });
  form.stopWaiting();
  expect(form.getState()).toMatchObject({
    pending: false,
    background: true,
    canRetry: true,
    error: null,
  });
  const result = await form.submit(client);
  expect(result).toEqual({ agentId: "1", workspaceId: "workspace" });
  release();
  expect(await first).toBeNull();
  expect(form.getState()).toMatchObject({ result, background: false, waiting: false });
  expect(preparations).toBe(1);
});

it("keeps the pending error and original request across edits until the run resolves", async () => {
  const form = ready();
  let ids = 0;
  const tasks: string[] = [];
  const client = {
    prepare: async () => ({ id: String(++ids) }),
    launch: async (request: { id: string; task: string }) => {
      tasks.push(request.id + " " + request.task);
      if (tasks.length === 1)
        return { pending: true as const, workspaceId: "one", error: "Enable Paseo tools" };
      if (tasks.length === 2)
        return {
          retryWithNewIdentity: true as const,
          workspaceId: "one",
          error: "Provider unavailable",
        };
      return { agentId: request.id, workspaceId: "two" };
    },
  };
  await form.submit(client);
  form.setTask("Edited");
  expect(form.getState()).toMatchObject({ error: "Enable Paseo tools", background: true });
  await form.submit(client);
  expect(form.getState()).toMatchObject({
    error: "Provider unavailable",
    background: false,
    canRetry: false,
  });
  expect(await form.submit(client)).toEqual({ agentId: "2", workspaceId: "two" });
  expect(tasks).toEqual(["1 Update tests", "1 Update tests", "2 Edited"]);
});

it.each([false, true])(
  "keeps the original request when Check again throws, edited=%s",
  async (edit) => {
    const form = ready();
    let ids = 0;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const launches: string[] = [];
    const client = {
      prepare: async () => ({ id: String(++ids) }),
      launch: async (request: { id: string; task: string }, waiting: () => boolean) => {
        launches.push(request.id + " " + request.task);
        if (launches.length === 1) {
          waiting();
          await gate;
          return { pending: true as const, workspaceId: "first" };
        }
        if (launches.length === 2) throw new Error("Connection lost");
        return { agentId: request.id, workspaceId: "next" };
      },
    };
    const first = form.submit(client);
    await Promise.resolve();
    form.stopWaiting();
    if (edit) form.setTask("Edited");
    expect(await form.submit(client)).toBeNull();
    finish();
    expect(await first).toBeNull();
    expect(form.getState()).toMatchObject({
      background: true,
      canRetry: true,
      error: "Connection lost",
      task: edit ? "Edited" : "Update tests",
    });
    expect(await form.submit(client)).toEqual({ agentId: "1", workspaceId: "next" });
    expect(launches).toEqual(Array(3).fill("1 Update tests"));
    expect(ids).toBe(1);
    expect(form.getState().background).toBe(false);
    if (edit) {
      expect(await form.submit(client)).toEqual({ agentId: "2", workspaceId: "next" });
      expect(launches[3]).toBe("2 Edited");
    }
  },
);

it("releases the edited draft only on explicit discard after repeated failures", async () => {
  const form = ready();
  let ids = 0;
  const requests: string[] = [];
  const client = {
    prepare: async () => ({ id: String(++ids) }),
    launch: async ({ id, task }: { id: string; task: string }) => {
      requests.push(id + " " + task);
      if (requests.length === 1)
        return { pending: true as const, workspaceId: "one", error: "Lost reply" };
      if (id === "1") throw new Error("Connection lost");
      return { agentId: id, workspaceId: "two" };
    },
  };
  await form.submit(client);
  form.setTask("Edited");
  for (let i = 0; i < 2; i++) {
    await form.submit(client);
    expect(form.getState()).toMatchObject({
      background: true,
      error: "Connection lost",
      task: "Edited",
    });
  }
  expect(requests).toEqual(Array(3).fill("1 Update tests"));
  form.discardOriginal();
  expect(form.getState()).toMatchObject({
    background: false,
    error: null,
    canRetry: false,
    task: "Edited",
  });
  expect(await form.submit(client)).toEqual({ agentId: "2", workspaceId: "two" });
  expect(requests[3]).toBe("2 Edited");
});
