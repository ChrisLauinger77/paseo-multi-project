import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { currentBranch, currentBranches } from "./git";

let root: string;
function git(...args: string[]) {
  execFileSync(
    "git",
    ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { stdio: "pipe" },
  );
}
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "multi-project-git-"));
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "Initial");
  // The branch a trimmed name would silently select instead.
  git("branch", "feature");
});
afterAll(() => rm(root, { recursive: true, force: true }));

it.each(["main", "team/base", "fix/ünïcode", "overhead", "team/HEAD-fix"])(
  "returns the full ref of %s",
  async (branch) => {
    git("checkout", "-B", branch);
    expect(await currentBranch(root)).toEqual({ currentBranchRef: `refs/heads/${branch}` });
  },
);
it.each(["feature\u00a0", "feature\u3000", "feature/x/HEAD", "HEAD"])(
  "refuses %j, which Paseo would change or reject",
  async (branch) => {
    git("symbolic-ref", "HEAD", `refs/heads/${branch}`);
    expect(await currentBranch(root)).toEqual({
      currentBranchRef: null,
      currentBranchError: "Paseo cannot use the current branch's exact name as a worktree base.",
    });
  },
);
it("explains a detached HEAD and an unreadable directory", async () => {
  git("checkout", "--detach", "main");
  expect(await currentBranch(root)).toEqual({
    currentBranchRef: null,
    currentBranchError: "No branch is checked out (detached HEAD).",
  });
  expect(await currentBranch(path.join(root, "missing"))).toEqual({
    currentBranchRef: null,
    currentBranchError: "Git could not read the current branch.",
  });
});
it("reads each directory once with at most four lookups at a time", async () => {
  const directories = Array.from({ length: 25 }, (_, index) => `/project-${index}`);
  const read: string[] = [];
  let active = 0;
  let peak = 0;
  const branches = await currentBranches([...directories, directories[0]!], async (cwd) => {
    read.push(cwd);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    return { currentBranchRef: `refs/heads${cwd}` };
  });
  expect(peak).toBe(4);
  expect(read).toEqual(directories);
  expect(branches.size).toBe(25);
  expect(branches.get("/project-24")).toEqual({ currentBranchRef: "refs/heads/project-24" });
});
