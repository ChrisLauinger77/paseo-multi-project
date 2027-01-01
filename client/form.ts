import type {
  CoordinatorProject,
  Isolation,
  TaskAgentConfig,
  TaskLaunch,
  TaskLaunchResult,
  TaskProject,
  TaskAttachment,
  WorktreeBase,
} from "../shared/contracts";
export interface TaskFormState {
  task: string;
  attachments: TaskAttachment[];
  attachmentPending: boolean;
  attachmentError: string | null;
  projects: TaskProject[];
  isolation: Isolation;
  worktreeBase: WorktreeBase;
  /** Where the coordinator starts. Null is the first selected project, undefined is not known yet. */
  coordinatorProject: CoordinatorProject | null | undefined;
  /** The saved setting differs from the one an outstanding launch attempt uses. */
  coordinatorSettingChanged: boolean;
  config: TaskAgentConfig | null;
  pending: boolean;
  error: string | null;
  result: { agentId: string; workspaceId: string } | null;
}
function sameCoordinator(
  left: TaskFormState["coordinatorProject"],
  right: TaskFormState["coordinatorProject"],
) {
  return JSON.stringify(left) === JSON.stringify(right);
}
export function createTaskForm() {
  let state: TaskFormState = {
    task: "",
    attachments: [],
    attachmentPending: false,
    attachmentError: null,
    projects: [],
    isolation: "local",
    worktreeBase: "default",
    coordinatorProject: undefined,
    coordinatorSettingChanged: false,
    config: null,
    pending: false,
    error: null,
    result: null,
  };
  const listeners = new Set<() => void>();
  let preferredIsolation: Isolation | null = null;
  let preferredWorktreeBase: WorktreeBase | null = null;
  let savedCoordinator: TaskFormState["coordinatorProject"];
  let attempt: { fingerprint: string; request: TaskLaunch } | undefined;
  function launchInput(config: TaskAgentConfig, coordinatorProject: CoordinatorProject | null) {
    return {
      task: state.task,
      attachments: state.attachments,
      projects: state.projects,
      isolation: state.isolation,
      ...(state.isolation === "worktree" &&
        state.worktreeBase === "current" && { worktreeBase: state.worktreeBase }),
      ...(coordinatorProject && { coordinatorProject }),
      config,
    };
  }
  function resolveCoordinator() {
    // The request in progress is already built, so keep showing its coordinator project.
    if (state.pending) return;
    // An unchanged retry keeps the coordinator project of its first attempt. Anything else
    // follows the saved setting, which can load or change while the form is open.
    const attempted = attempt?.request.coordinatorProject ?? null;
    const retrying =
      attempt &&
      state.config &&
      JSON.stringify(launchInput(state.config, attempted)) === attempt.fingerprint;
    state.coordinatorProject = retrying ? attempted : savedCoordinator;
    state.coordinatorSettingChanged =
      savedCoordinator !== undefined &&
      !sameCoordinator(state.coordinatorProject, savedCoordinator);
  }
  function publish(patch: Partial<TaskFormState>) {
    state = { ...state, ...patch };
    state.isolation = state.projects.every((p) => p.projectKind === "git")
      ? (preferredIsolation ?? "local")
      : "local";
    state.worktreeBase = preferredWorktreeBase ?? "default";
    resolveCoordinator();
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
    setWorktreeBase(worktreeBase: WorktreeBase) {
      if (state.pending) return;
      preferredWorktreeBase = worktreeBase;
      edit({});
    },
    setDefaultWorktreeBase(worktreeBase: WorktreeBase) {
      if (preferredWorktreeBase) return;
      preferredWorktreeBase = worktreeBase;
      publish({});
    },
    /** Undefined means the setting cannot be read, which blocks new launches. */
    setSavedCoordinatorProject(project: TaskFormState["coordinatorProject"]) {
      if (sameCoordinator(savedCoordinator, project)) return;
      savedCoordinator = project;
      publish({});
    },
    /** Gives up the outstanding attempt, so the next launch uses the current setting. */
    adoptCoordinatorSetting() {
      if (state.pending) return;
      attempt = undefined;
      edit({});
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
        !state.config ||
        state.coordinatorProject === undefined
      )
        return null;
      // Defaults that load late must not change the request identity of a retry.
      preferredIsolation ??= state.isolation;
      preferredWorktreeBase ??= state.worktreeBase;
      const input = launchInput(state.config, state.coordinatorProject);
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
