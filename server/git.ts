import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_CONCURRENT_LOOKUPS = 4;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const INEXACT_NAME = "Paseo cannot use the current branch's exact name as a worktree base.";

export type CurrentBranch =
  | { currentBranchRef: string }
  | { currentBranchRef: null; currentBranchError: string };

function failed(currentBranchError: string): CurrentBranch {
  return { currentBranchRef: null, currentBranchError };
}

/**
 * Whether Paseo can use a branch ref as a worktree base without altering it. Paseo trims the base,
 * which can turn it into another existing branch, and refuses names ending in /HEAD.
 */
function isExactBase(ref: string) {
  return ref === ref.trim() && !ref.endsWith("/HEAD");
}

/**
 * The branch checked out in a directory as a full ref. The refs/heads/ prefix makes Paseo use the
 * local branch, including unpushed commits, where a bare name can resolve to the remote one.
 * Rejects only when the signal aborts, which also stops Git.
 */
export async function currentBranch(cwd: string, signal: AbortSignal): Promise<CurrentBranch> {
  let output: Buffer;
  try {
    ({ stdout: output } = await run("git", ["symbolic-ref", "--quiet", "HEAD"], {
      cwd,
      encoding: "buffer",
      signal,
      timeout: 5000,
      windowsHide: true,
    }));
  } catch (error) {
    signal.throwIfAborted();
    // With --quiet, exit code 1 means HEAD is not a symbolic ref.
    return (error as { code?: unknown }).code === 1
      ? failed("No branch is checked out (detached HEAD).")
      : failed("Git could not read the current branch.");
  }
  let ref: string;
  try {
    // Only the line ending: branch names can end in other whitespace, such as U+00A0.
    ref = utf8.decode(output).replace(/\r?\n$/, "");
  } catch {
    return failed(INEXACT_NAME);
  }
  if (!ref.startsWith("refs/heads/")) return failed("HEAD does not point to a local branch.");
  if (!isExactBase(ref)) return failed(INEXACT_NAME);
  return { currentBranchRef: ref };
}

/**
 * Reads the current branch of each directory with a limited number of Git processes at once.
 * Rejects and starts no further lookups when the signal aborts.
 */
export async function currentBranches(
  directories: readonly string[],
  signal: AbortSignal,
  read: (cwd: string, signal: AbortSignal) => Promise<CurrentBranch> = currentBranch,
): Promise<Map<string, CurrentBranch>> {
  const queue = [...new Set(directories)];
  const branches = new Map<string, CurrentBranch>();
  async function work() {
    for (let cwd = queue.shift(); cwd !== undefined; cwd = queue.shift()) {
      signal.throwIfAborted();
      branches.set(cwd, await read(cwd, signal));
    }
  }
  await Promise.all(Array.from({ length: MAX_CONCURRENT_LOOKUPS }, work));
  return branches;
}
