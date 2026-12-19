import type {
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
  isolation: "local" | "worktree";
  config: TaskAgentConfig | null;
  pending: boolean;
  waiting: boolean;
  background: boolean;
  canRetry: boolean;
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
    waiting: false,
    background: false,
    canRetry: false,
    error: null,
    result: null,
  };
  const listeners = new Set<() => void>();
  let submission = 0;
  let attempt: { fingerprint: string; request: TaskLaunch } | undefined;
  function publish(patch: Partial<TaskFormState>) {
    state = { ...state, ...patch };
    if (!state.projects.every((p) => p.projectKind === "git")) state.isolation = "local";
    for (const listener of listeners) listener();
  }
  function edit(patch: Partial<TaskFormState>) {
    if (!state.pending)
      publish({ ...patch, background: false, canRetry: false, error: null, result: null });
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
    setIsolation(isolation: "local" | "worktree") {
      edit({ isolation });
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
    stopWaiting() {
      if (!state.pending) return;
      submission++;
      publish({ pending: false, waiting: false, background: true, canRetry: true });
    },
    async submit(client: {
      prepare(): Promise<{ id: string }>;
      launch(input: TaskLaunch, keepWaiting: () => boolean): Promise<TaskLaunchResult>;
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
      const input = {
        task: state.task,
        attachments: state.attachments,
        projects: state.projects,
        isolation: state.isolation,
        config: state.config,
      };
      const fingerprint = JSON.stringify(input);
      const current = ++submission;
      publish({ pending: true, background: false, canRetry: false, error: null, result: null });
      try {
        if (attempt?.fingerprint !== fingerprint) {
          const { id } = await client.prepare();
          if (current !== submission) return null;
          attempt = { fingerprint, request: { ...input, id } };
        }
        const result = await client.launch(attempt.request, () => {
          if (current !== submission) return false;
          if (!state.waiting) publish({ waiting: true });
          return true;
        });
        if (current !== submission) return null;
        if ("pending" in result) {
          publish({ pending: false, waiting: false, background: true, canRetry: true });
          return null;
        }
        if ("retryWithNewIdentity" in result) {
          attempt = undefined;
          publish({ pending: false, waiting: false, error: result.error });
          return null;
        }
        attempt = undefined;
        publish({ pending: false, waiting: false, result });
        return result;
      } catch (error) {
        if (current !== submission) return null;
        publish({
          pending: false,
          waiting: false,
          canRetry: attempt?.fingerprint === fingerprint,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
  };
}
