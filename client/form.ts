import type {
  Isolation,
  TaskAgentConfig,
  TaskLaunch,
  TaskLaunchResult,
  TaskProject,
  TaskAttachment,
} from "../shared/contracts";
export interface TaskFormState {
  task: string;
  attachments: TaskAttachment[];
  attachmentPending: boolean;
  attachmentError: string | null;
  projects: TaskProject[];
  isolation: Isolation;
  config: TaskAgentConfig | null;
  pending: boolean;
  error: string | null;
  result: { agentId: string; workspaceId: string } | null;
}
export function createTaskForm() {
  let state: TaskFormState = {
    task: "",
    attachments: [],
    attachmentPending: false,
    attachmentError: null,
    projects: [],
    isolation: "local",
    config: null,
    pending: false,
    error: null,
    result: null,
  };
  const listeners = new Set<() => void>();
  let preferredIsolation: Isolation | null = null;
  let attempt: { fingerprint: string; request: TaskLaunch } | undefined;
  function publish(patch: Partial<TaskFormState>) {
    state = { ...state, ...patch };
    state.isolation = state.projects.every((p) => p.projectKind === "git")
      ? (preferredIsolation ?? "local")
      : "local";
    for (const listener of listeners) listener();
  }
  function edit(patch: Partial<TaskFormState>) {
    if (!state.pending) publish({ ...patch, error: null, result: null });
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAttachments(attachments: TaskAttachment[]) {
      edit({ attachments: [...attachments], attachmentError: null });
    },
    setAttachmentStatus(attachmentPending: boolean, attachmentError: string | null = null) {
      if (!state.pending) publish({ attachmentPending, attachmentError });
    },
    setTask(task: string) {
      edit({ task });
    },
    setConfig(config: TaskAgentConfig | null) {
      edit({ config });
    },
    setIsolation(isolation: Isolation) {
      if (state.pending) return;
      preferredIsolation = isolation;
      edit({});
    },
    setDefaultIsolation(isolation: Isolation) {
      if (preferredIsolation) return;
      preferredIsolation = isolation;
      publish({});
    },
    clearProjects() {
      edit({ projects: [] });
    },
    toggleProject(project: TaskProject) {
      edit({
        projects: state.projects.some((p) => p.projectId === project.projectId)
          ? state.projects.filter((p) => p.projectId !== project.projectId)
          : [...state.projects, project],
      });
    },
    async submit(client: {
      prepare(): Promise<{ id: string }>;
      launch(input: TaskLaunch): Promise<TaskLaunchResult>;
    }) {
      if (
        state.pending ||
        state.attachmentPending ||
        state.attachmentError ||
        !state.task.trim() ||
        !state.projects.length ||
        !state.config
      )
        return null;
      // A default that loads late must not change the request identity of a retry.
      preferredIsolation ??= state.isolation;
      const input = {
        task: state.task,
        attachments: state.attachments,
        projects: state.projects,
        isolation: state.isolation,
        config: state.config,
      };
      const fingerprint = JSON.stringify(input);
      publish({ pending: true, error: null });
      try {
        if (attempt?.fingerprint !== fingerprint) {
          const { id } = await client.prepare();
          attempt = { fingerprint, request: { ...input, id } };
        }
        const result = await client.launch(attempt.request);
        if ("retryWithNewIdentity" in result) {
          attempt = undefined;
          publish({ pending: false, error: result.error });
          return null;
        }
        attempt = undefined;
        publish({ pending: false, result });
        return result;
      } catch (error) {
        publish({ pending: false, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },
  };
}
