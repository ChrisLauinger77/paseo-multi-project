import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const TASK_LABEL = "paseo.multi-project-task";
export const PLUGIN_LABEL = "multi-project.plugin";
export const INPUT_LABEL = "multi-project.input";
export const DISCOVERY_TOOL = "multi_project_list_projects";
export const ATTACHMENTS_TOOL = "multi_project_task_attachments";
export const projectSchema = z.object({
  projectId: z.string(),
  projectDisplayName: z.string(),
  projectCustomName: z.string().nullable().optional(),
  projectRootPath: z.string(),
  projectKind: z.enum(["git", "non_git", "directory"]),
});
export type TaskProject = z.infer<typeof projectSchema>;
export const agentConfigSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  featureValues: z.record(z.string(), z.union([z.boolean(), z.string(), z.null()])).optional(),
});
export type TaskAgentConfig = z.infer<typeof agentConfigSchema>;

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS = 8;
export const MAX_TASK_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const attachmentSchema = z.object({
  id: z.uuid(),
  fileName: z
    .string()
    .min(1)
    .max(255)
    .refine(
      (name) =>
        !name.includes("/") &&
        !name.includes("\\") &&
        Array.from(name).every((character) => character.charCodeAt(0) >= 32),
      "Use a file name without control characters or directory separators",
    ),
  mimeType: z.string().min(1).max(150),
  size: z.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
});
export type TaskAttachment = z.infer<typeof attachmentSchema>;
export interface ResolvedAttachment extends TaskAttachment {
  path: string;
}
export const uploadAttachmentRpc = defineRpc({
  name: "attachments.upload",
  input: z.object({
    fileName: attachmentSchema.shape.fileName,
    mimeType: attachmentSchema.shape.mimeType,
    data: z.string().max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4),
  }),
  output: attachmentSchema,
});
export const importAttachmentRpc = defineRpc({
  name: "attachments.import",
  input: z.object({
    path: z.string().min(1).max(4096),
    maxBytes: z.number().int().positive().max(MAX_ATTACHMENT_BYTES).optional(),
  }),
  output: attachmentSchema,
});

export const launchSchema = z
  .object({
    id: z.uuid(),
    task: z
      .string()
      .min(1)
      .max(100000)
      .refine((value) => Boolean(value.trim()), "Enter a task"),
    projects: z.array(projectSchema).min(1).max(100),
    isolation: z.enum(["local", "worktree"]),
    config: agentConfigSchema,
    attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).optional(),
  })
  .refine(
    (input) => new Set(input.projects.map((p) => p.projectId)).size === input.projects.length,
    "Select each project once",
  )
  .refine(
    (input) =>
      new Set((input.attachments || []).map((file) => file.id)).size ===
      (input.attachments || []).length,
    "Attach each file once",
  )
  .refine(
    (input) =>
      (input.attachments || []).reduce((total, file) => total + file.size, 0) <=
      MAX_TASK_ATTACHMENT_BYTES,
    "Attachments must total 20 MiB or less",
  );
export type TaskLaunch = z.infer<typeof launchSchema>;
const optionSchema = z.object({ id: z.string(), label: z.string() });
export const catalogRpc = defineRpc({
  name: "catalog.read",
  input: z.object({}),
  output: z.object({
    projects: z.array(projectSchema),
    providers: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        status: z.string(),
        error: z.string().optional(),
        modes: z.array(optionSchema),
        models: z.array(optionSchema.extend({ thinkingOptions: z.array(optionSchema) })),
      }),
    ),
  }),
});
export const validateLaunchRpc = defineRpc({
  name: "tasks.validate",
  input: launchSchema,
  output: z.object({}),
});
export function deriveTitle(task: string) {
  return task.trim().split(/\r?\n/)[0]!.replace(/\s+/g, " ").slice(0, 60);
}

export const RUN_METADATA = "multi-project.run";
export const LAUNCH_METADATA = "multi-project.launch";
export const CANCELLED_METADATA = "multi-project.cancelled";
// Pass the SDK snapshot through unchanged. Validate only placement, the
// directory used by workspace.agents.create(), and our own metadata.
export const coordinatorWorkspaceSchema = z.looseObject({
  id: z.string().min(1),
  workspaceDirectory: z.string().min(1),
  workspaceKind: z.literal("directory"),
  projectId: z.null(),
  metadata: z.looseObject({ [RUN_METADATA]: z.uuid() }),
});
export const coordinatorRpc = defineRpc({
  name: "tasks.coordinator",
  input: z.object({ task: launchSchema, workspace: coordinatorWorkspaceSchema }),
  output: z.union([
    z.object({ agentId: z.string(), workspaceId: z.string() }),
    z.object({ pending: z.literal(true), workspaceId: z.string() }),
    z.object({ failureId: z.uuid(), message: z.string(), workspaceId: z.string() }),
    z.object({ error: z.string(), workspaceId: z.string(), cancelled: z.literal(true).optional() }),
  ]),
});
export type CoordinatorRequest = z.infer<typeof coordinatorRpc.input>;
export type CoordinatorResult = z.infer<typeof coordinatorRpc.output>;
export const waitForLaunchRpc = defineRpc({
  name: "tasks.wait",
  input: launchSchema,
  output: coordinatorRpc.output.nullable(),
});
export const acknowledgeFailureRpc = defineRpc({
  name: "tasks.acknowledge",
  input: z.object({ runId: z.uuid(), failureId: z.uuid() }),
  output: z.object({}),
});
export type FailureReceipt = z.infer<typeof acknowledgeFailureRpc.input>;
export const cancelLaunchRpc = defineRpc({
  name: "tasks.cancel",
  // Without a unique workspace, check registration only.
  input: z.object({ runId: z.uuid(), workspace: coordinatorWorkspaceSchema.nullable() }),
  output: z.enum(["pending", "registered", "cancelled", "gone", "retained"]),
});
export type CancelRequest = z.infer<typeof cancelLaunchRpc.input>;
export type CancelResult = z.infer<typeof cancelLaunchRpc.output>;
export type TaskLaunchResult =
  | Extract<CoordinatorResult, { agentId: string }>
  | { pending: true; workspaceId: string | null; error?: string; acknowledge?: () => void }
  | { error: string; workspaceId: string | null; retryWithNewIdentity: true };
export const featuresRpc = defineRpc({
  name: "features.read",
  input: z.object({ config: agentConfigSchema, cwd: z.string().optional() }),
  output: z.object({
    features: z.array(
      z.discriminatedUnion("type", [
        z.object({
          type: z.literal("toggle"),
          id: z.string(),
          label: z.string(),
          value: z.boolean(),
        }),
        z.object({
          type: z.literal("select"),
          id: z.string(),
          label: z.string(),
          value: z.string().nullable(),
          options: z.array(optionSchema),
        }),
      ]),
    ),
  }),
});
export const prepareRpc = defineRpc({
  name: "tasks.prepare",
  input: z.object({}),
  output: z.object({ id: z.uuid() }),
});

export interface TaskArchive {
  agentId: string;
  archiveWorkers: boolean;
  archiveEmptyWorkspaces?: boolean;
}
export interface TaskArchiveResult {
  archivedAt: string;
  workspaceCleanupErrors?: string[];
}

export type TaskCatalog = z.infer<typeof catalogRpc.output>;
export type TaskFeatures = z.infer<typeof featuresRpc.output>;
