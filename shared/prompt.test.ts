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
    expect(instructions).toContain("Steps 1–3 are for initial dispatch");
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
    expect(followUp).toContain(
      "Do not call create_agent or create_workspace for an existing worker",
    );
    expect(followUp).toContain("or create a duplicate worktree");
    expect(followUp).toContain("yield and rely on the same completion notifications");
    expect(followUp).toContain("completion of an earlier turn does not complete the follow-up");
    expect(followUp).toContain("return one consolidated result for the affected projects");
    expect(followUp).toContain("changes, validation, failures, and pending user actions");
  },
);
