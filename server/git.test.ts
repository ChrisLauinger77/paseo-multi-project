import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { currentBranch, currentBranches } from "./git";

const { signal } = new AbortController();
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

it.each(["main", "team/base", "fix/ünïcode", "overhead", "team/HEAD-fix", "literal\uFFFD"])(
  "returns the full ref of %s",
  async (branch) => {
    git("checkout", "-B", branch);
    expect(await currentBranch(root, signal)).toEqual({ currentBranchRef: `refs/heads/${branch}` });
  },
);
it.each(["feature\u00a0", "feature\u3000", "feature/x/HEAD", "HEAD"])(
  "refuses %j, which Paseo would change or reject",
  async (branch) => {
    git("symbolic-ref", "HEAD", `refs/heads/${branch}`);
    expect(await currentBranch(root, signal)).toEqual({
      currentBranchRef: null,
      currentBranchError: "Paseo cannot use the current branch's exact name as a worktree base.",
    });
  },
);
it("refuses a branch name that is not valid UTF-8", async () => {
  await writeFile(
    path.join(root, ".git", "HEAD"),
    Buffer.concat([Buffer.from("ref: refs/heads/literal"), Buffer.from([0xff, 0x0a])]),
  );
  expect(await currentBranch(root, signal)).toEqual({
    currentBranchRef: null,
    currentBranchError: "Paseo cannot use the current branch's exact name as a worktree base.",
  });
});
it("explains a detached HEAD and an unreadable directory", async () => {
  git("checkout", "--detach", "main");
  expect(await currentBranch(root, signal)).toEqual({
    currentBranchRef: null,
    currentBranchError: "No branch is checked out (detached HEAD).",
  });
  expect(await currentBranch(path.join(root, "missing"), signal)).toEqual({
    currentBranchRef: null,
    currentBranchError: "Git could not read the current branch.",
  });
});
it("reads each directory once with at most four lookups at a time", async () => {
  const directories = Array.from({ length: 25 }, (_, index) => `/project-${index}`);
  const read: string[] = [];
  let active = 0;
  let peak = 0;
  const branches = await currentBranches([...directories, directories[0]!], signal, async (cwd) => {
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
it("starts no queued lookups after cancellation", async () => {
  const controller = new AbortController();
  const read: string[] = [];
  const result = currentBranches(
    Array.from({ length: 25 }, (_, index) => `/project-${index}`),
    controller.signal,
    async (cwd) => {
      read.push(cwd);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { currentBranchRef: "refs/heads/main" };
    },
  );
  controller.abort(new Error("Task cancelled"));
  await expect(result).rejects.toThrow("Task cancelled");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(read).toHaveLength(4);
});
it.skipIf(process.platform === "win32")("stops a running Git process on cancellation", async () => {
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "git"), "#!/bin/sh\necho $$ > pid\nexec sleep 30\n");
  await chmod(path.join(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  try {
    const controller = new AbortController();
    const result = currentBranch(root, controller.signal);
    const pid = await vi.waitFor(async () => {
      const value = Number(await readFile(path.join(root, "pid"), "utf8"));
      expect(value).toBeGreaterThan(0);
      return value;
    });
    controller.abort(new Error("Task cancelled"));
    await expect(result).rejects.toThrow("Task cancelled");
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  } finally {
    vi.unstubAllEnvs();
  }
});
