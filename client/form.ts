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
function draftInput({
  task,
  attachments,
  projects,
  isolation,
  config,
}: TaskFormState | TaskLaunch) {
  if (!task.trim() || !projects.length || !config) return null;
  return { task, attachments, projects, isolation, config };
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
    if (state.pending) return;
    if (state.background) publish(patch);
    else publish({ ...patch, canRetry: false, error: null, result: null });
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
    dispose() {
      // Unmount can also happen before the first wait response.
      submission++;
    },
    stopWaiting() {
      if (!state.waiting) return;
      submission++;
      publish({ pending: false, waiting: false, background: true, canRetry: true });
    },
    discardOriginal() {
      if (state.pending || !state.background) return;
      // This only forgets the local retry. Paseo may still finish the run.
      submission++;
      attempt = undefined;
      publish({ background: false, canRetry: false, error: null });
    },
    async submit(client: {
      prepare(): Promise<{ id: string }>;
      launch(
        input: TaskLaunch,
        keepWaiting: (waiting?: boolean) => boolean,
      ): Promise<TaskLaunchResult>;
    }) {
      if (state.pending) return null;
      // Edits made while detached are a draft. Check again always follows
      // the original request until its outcome is known.
      const background = state.background;
      const draft = background && attempt ? attempt.request : state;
      if (draft === state && (state.attachmentPending || state.attachmentError)) return null;
      const input = draftInput(draft);
      if (!input) return null;
      const fingerprint = JSON.stringify(input);
      const current = ++submission;
      publish({ pending: true, canRetry: false, error: null, result: null });
      try {
        if (attempt?.fingerprint !== fingerprint) {
          const { id } = await client.prepare();
          if (current !== submission) return null;
          attempt = { fingerprint, request: { ...input, id } };
        }
        const result = await client.launch(attempt.request, (waiting = true) => {
          if (current !== submission) return false;
          if (waiting !== state.waiting) publish({ waiting });
          return true;
        });
        if (current !== submission) return null;
        if ("pending" in result) {
          publish({
            pending: false,
            waiting: false,
            background: true,
            canRetry: true,
            error: result.error ?? null,
          });
          result.acknowledge?.();
          return null;
        }
        if ("retryWithNewIdentity" in result) {
          attempt = undefined;
          publish({ pending: false, waiting: false, background: false, error: result.error });
          return null;
        }
        attempt = undefined;
        publish({ pending: false, waiting: false, background: false, result });
        return result;
      } catch (error) {
        if (current !== submission) return null;
        const message = error instanceof Error ? error.message : String(error);

        publish({
          pending: false,
          waiting: false,
          // A failed check says nothing about whether the original task
          // started. Keep following it even if the draft has changed.
          background: background || state.waiting,
          canRetry: attempt?.fingerprint === fingerprint,
          error: message,
        });
        return null;
      }
    },
  };
}
