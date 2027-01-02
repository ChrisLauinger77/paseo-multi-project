# Multi-project tasks

Give one task to several existing Paseo projects. A coordinator prepares Local or managed Worktree workspaces, starts one child agent per selected project in parallel, and waits for Paseo’s default completion notifications from those workers. It reports a consolidated result in its normal chat.

Open the plugin from the sidebar or Command Center. The task picker and Agent defaults project picker list projects alphabetically by their displayed name. Search for projects, choose Local or Worktree and a provider/model, then expand Agent options for provider-specific settings. Worktree isolation is available only for Git projects. The coordinator names each worker workspace and branch after the task. Each new worktree gets a fresh branch based on the repository's default branch or the project's checked-out local branch, depending on **Worktree base**. Worktrees start from committed changes.

For tasks started with v0.8.0 or later, send follow-ups in the coordinator chat. The coordinator answers questions from existing results and delegates additional work to the relevant workers in their existing conversations, workspaces, and branches. It queues follow-ups for busy workers and reports the affected projects together. Ask explicitly if you want a fresh worktree for a Git project. For files added in the chat, the coordinator shares accessible paths with workers and tells you when it can provide only a description of an inline image.

Attach files or images on desktop/web or import a file from the daemon host to share context with the coordinator and all project workers. Recent tasks links to coordinators and workers and offers Archive, with a choice to archive workers or keep them as independent agents. Archiving preserves project files and worktrees. Optional cleanup of empty Local and No project workspaces is off by default and preserves workspaces still in use. Change its default in the settings, or decide for each task in the Archive dialog.

The plugin needs registered projects and an available provider with Paseo tools enabled. The installed plugin release determines the version requirement for both the Paseo daemon and the connected app.

| Plugin release | Paseo requirement  |
| -------------- | ------------------ |
| v0.7.0–v0.8.0  | `>=0.23.3`         |
| v0.1.7–v0.6.0  | `>=0.15.0`         |
| v0.1.6         | `>=0.15.0 <0.17.0` |
| v0.1.0–v0.1.5  | `>=0.15.4 <0.16.0` |

CI tests against stock Paseo 0.23.3. The interface is English. Desktop and compact browser layouts are tested. Native mobile execution needs verification.

Open **Agent defaults** with the settings button on the task screen, or from the plugin's settings, to save one model and set of agent options per provider. Set **Default isolation** to start new tasks with Local or Worktree, and **Default worktree base** to choose where their worktrees start. **Coordinator project** defaults to **First selected project**. Choose any registered project, including a non-Git directory, or choose **No project** (available starting in v0.7.0) for a separate Paseo-managed directory per task. Workers still run in the selected projects using the task's isolation. Choose a project context to edit options supplied by its configuration. New tasks load the selected provider's defaults and let you edit them for that task. The coordinator and project workers use the task's final provider and options. Paseo stores the defaults on that host and shares them with connected clients. They survive reloads and updates and are deleted when you remove the plugin installation.

Project names/paths, task text, attachments and worker results are sent to your configured agent providers. For **No project**, the plugin names the workspace from the task's first line and sends the full task prompt and attachments directly to the configured coordinator. Tasks that start worktrees from the current branch also send the selected projects' current branch names. The plugin reads project/provider/agent information and stores task input and attachment references on coordinator labels. Paseo stores prompts and agent history. The plugin runs locally on the daemon with the user's access and has no separate hosted service, telemetry or additional API key.

Attachment copies and integrity metadata are stored on the daemon host under `~/.paseo-multi-project/attachments`, outside project repositories. Copies are never pruned automatically; removed drafts and failed launches still leave copies, as do task archival and plugin removal. Deleting a copy referenced by a coordinator, including an archived one, makes that task's attachment tool and launch retries fail. Original files are preserved. See the [README's data and scope guidance](https://github.com/ChrisLauinger77/paseo-multi-project#data-and-scope) for storage configuration and deletion guidance.

Failed launches retain your input for retry. After a confirmed coordinator startup failure, the plugin attempts to archive its verified empty launch workspace. An uncertain outcome preserves the workspace and retry identity. You can inspect a managed directory left by an attempt under **No project** in Paseo. The optional task archival cleanup applies to empty Local project workspaces and the task's own No project workspace. Paseo removes that workspace's empty folder; a folder with files is kept.

Permissions remain user decisions. Worktree creation does not fall back to Local on failure. Keep the plugin enabled while its coordinators are active. The plugin does not migrate running tasks from a custom Paseo fork.
