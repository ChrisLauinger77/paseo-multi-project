import { expect, test } from "vitest";
import { buildOrchestrationPrompt } from "./prompt";

test.each(["local", "worktree"] as const)(
  "gives the coordinator follow-up instructions for %s tasks",
  (isolation) => {
    const task = "  Fix the parser.\n\nRun the test suite.\n";
    const prompt = buildOrchestrationPrompt({
      task,
      projects: [
        {
          projectId: "parser",
          projectDisplayName: "Parser",
          projectRootPath: "/projects/parser",
          projectKind: "git",
        },
      ],
      isolation,
      runId: "30beb5e0-a914-400a-9396-ec36defca468",
      agent: { provider: "codex", model: "test" },
    });
    const [instructions, userTask] = prompt.split(
      "\n\nUser task (verbatim, from here to the end of this message):\n\n",
    );
    expect(userTask).toBe(task);
    expect(instructions).toContain("Steps 1–3 describe initial dispatch");
    expect(instructions).toContain(
      "record each project ID with its worker agent ID, workspace ID, and branch",
    );

    const followUp = instructions!.split("Follow-up requests in this coordinator chat\n\n")[1];
    expect(followUp).toContain("Answer simple questions about existing results directly");
    expect(followUp).toContain("without contacting workers");
    expect(followUp).toContain("relevant workers among the selected projects");
    expect(followUp).toContain("send_agent_prompt with each existing worker's agentId");
    expect(followUp).toContain(
      "build on its prior context, stay in its existing workspace and branch",
    );
    expect(followUp).toContain('Set activeTurnBehavior to "queue"');
    expect(followUp).toContain(
      "For a worker you have verified is archived, omit activeTurnBehavior",
    );
    expect(followUp).toContain("Avoid duplicate workers and worktrees");
    expect(followUp).toContain("dispatch it if confirmed never dispatched");
    expect(followUp).toContain("replace its worker if confirmed gone");
    expect(followUp).toContain("Reuse the project's workspace if it still exists");
    expect(followUp).toContain("If the user expressly requests a fresh worktree");
    if (isolation === "local") {
      expect(followUp).toContain(
        "This overrides the Local setup rule. If creation fails, report the project as blocked. Never fall back to Local or create the worktree with shell commands.",
      );
    }
    expect(followUp).toContain("If dispatch, creation, or deletion is uncertain");
    expect(followUp).toContain("Check the subscribed field returned by send_agent_prompt");
    expect(followUp).toContain("call subscribe_agent with the same agentId before yielding");
    expect(followUp).toContain("If the subscription reports an idle or closed worker");
    expect(followUp).toContain("One completion notification can cover both");
    expect(followUp).toContain("use get_agent_status and get_agent_activity");
    expect(followUp).toContain("recover any earlier report");
    expect(followUp).toContain("yield again without polling");
    expect(followUp).toContain("new file's name, MIME type, and verified absolute host path");
    expect(followUp).toContain(
      "If an inline image has no accessible path, describe what you can see",
    );
    expect(followUp).toContain("tell the user that the worker received a description");
    expect(followUp).toContain("return one consolidated result for the affected projects");
    expect(followUp).toContain("changes, validation, failures, and pending user actions");
  },
);
