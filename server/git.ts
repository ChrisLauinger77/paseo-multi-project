import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_CONCURRENT_LOOKUPS = 4;

export type CurrentBranch =
  | { currentBranchRef: string }
  | { currentBranchRef: null; currentBranchError: string };

function failed(currentBranchError: string): CurrentBranch {
  return { currentBranchRef: null, currentBranchError };
}

/**
 * Whether Paseo can use a branch ref as a worktree base without altering it. Paseo trims the base,
 * which can turn it into another existing branch, and refuses names ending in /HEAD. A name that
 * is not valid UTF-8 has already lost bytes in decoding.
 */
function isExactBase(ref: string) {
  return ref === ref.trim() && !ref.endsWith("/HEAD") && !ref.includes("\uFFFD");
}

/**
 * The branch checked out in a directory as a full ref. The refs/heads/ prefix makes Paseo use the
 * local branch, including unpushed commits, where a bare name can resolve to the remote one.
 */
export async function currentBranch(cwd: string): Promise<CurrentBranch> {
  let ref: string;
  try {
    const { stdout } = await run("git", ["symbolic-ref", "--quiet", "HEAD"], {
      cwd,
      timeout: 5000,
      windowsHide: true,
    });
    // Only the line ending: branch names can end in other whitespace, such as U+00A0.
    ref = stdout.replace(/\r?\n$/, "");
  } catch (error) {
    // With --quiet, exit code 1 means HEAD is not a symbolic ref.
    return (error as { code?: unknown }).code === 1
      ? failed("No branch is checked out (detached HEAD).")
      : failed("Git could not read the current branch.");
  }
  if (!ref.startsWith("refs/heads/")) return failed("HEAD does not point to a local branch.");
  if (!isExactBase(ref))
    return failed("Paseo cannot use the current branch's exact name as a worktree base.");
  return { currentBranchRef: ref };
}

/** Reads the current branch of each directory with a limited number of Git processes at once. */
export async function currentBranches(
  directories: readonly string[],
  read: (cwd: string) => Promise<CurrentBranch> = currentBranch,
): Promise<Map<string, CurrentBranch>> {
  const queue = [...new Set(directories)];
  const branches = new Map<string, CurrentBranch>();
  async function work() {
    for (let cwd = queue.shift(); cwd !== undefined; cwd = queue.shift())
      branches.set(cwd, await read(cwd));
  }
  await Promise.all(Array.from({ length: MAX_CONCURRENT_LOOKUPS }, work));
  return branches;
}
