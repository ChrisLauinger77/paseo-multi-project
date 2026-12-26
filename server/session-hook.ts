import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  attachmentSchema,
  INPUT_LABEL,
  isolationSchema,
  MAX_ATTACHMENTS,
  PLUGIN_LABEL,
  projectSchema,
  worktreeBaseSchema,
} from "../shared/contracts";
import { attachmentTool } from "./attachment-tool";
import type { AttachmentStore } from "./attachments";
import { discoveryTool } from "./discovery";

const attachmentInput = z.object({
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).optional(),
});
const currentBranchInput = z.object({
  isolation: z.literal(isolationSchema.enum.worktree),
  worktreeBase: z.literal(worktreeBaseSchema.enum.current),
  projects: z.array(projectSchema),
});
type Labels = Readonly<Record<string, string>>;
type SessionPaseo = {
  agents: {
    ref(id: string): { refresh(): Promise<{ agent: { labels: Labels } } | null> };
  };
};

function warn(agentId: string, reason: string) {
  console.warn(`Multi-project session ${agentId}: ${reason}`);
}

function coordinatorInput(agentId: string, labels: Labels): unknown {
  const label = labels[INPUT_LABEL];
  if (!label) {
    warn(agentId, "missing input label");
    return undefined;
  }
  try {
    return JSON.parse(label);
  } catch {
    warn(agentId, "malformed input JSON");
    return undefined;
  }
}

function inputAttachments(agentId: string, input: unknown) {
  if (input === undefined) return [];
  const parsed = attachmentInput.safeParse(input);
  if (!parsed.success) {
    warn(agentId, "invalid attachments schema");
    return [];
  }
  return parsed.data.attachments || [];
}

/** Projects whose branch the coordinator needs. Empty unless worktrees start from it. */
function branchTargets(input: unknown) {
  const parsed = currentBranchInput.safeParse(input);
  return parsed.success ? parsed.data.projects : [];
}

export function sessionOpenHook(store: AttachmentStore) {
  return async (
    { request }: { request: PluginSessionOpenRequest },
    { paseo }: { paseo: SessionPaseo },
  ) => {
    if (request.purpose === "history") return;
    const tools = [...request.tools];
    let files;
    if (request.labels[PLUGIN_LABEL] === "true") {
      const input = coordinatorInput(request.agentId, request.labels);
      tools.push(discoveryTool(branchTargets(input)));
      files = inputAttachments(request.agentId, input);
    } else {
      const parentId = request.labels["paseo.parent-agent-id"];
      if (!parentId) return;
      let parent;
      try {
        parent = (await paseo.agents.ref(parentId).refresh())?.agent;
      } catch {
        warn(request.agentId, "parent lookup failed");
        return;
      }
      if (!parent || parent.labels[PLUGIN_LABEL] !== "true") return;
      files = inputAttachments(request.agentId, coordinatorInput(request.agentId, parent.labels));
    }
    if (files.length) tools.push(attachmentTool(files, store));
    return { ...request, tools };
  };
}
