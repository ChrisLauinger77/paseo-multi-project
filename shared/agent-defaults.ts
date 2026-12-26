import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { agentConfigSchema, isolationSchema, projectSchema, worktreeBaseSchema } from "./contracts";

export const agentDefaults = defineSettings({
  id: "agent-defaults",
  scope: "host",
  version: 1,
  schema: z.object({
    providers: z.record(z.string().min(1), agentConfigSchema.omit({ provider: true })).default({}),
    isolation: isolationSchema.default("local"),
    worktreeBase: worktreeBaseSchema.default("default"),
    // Snapshot of the registered project, so a removed or changed project can be reported.
    coordinatorProject: projectSchema.optional(),
  }),
});

export type ProviderDefaults = z.output<typeof agentDefaults.schema>["providers"];
