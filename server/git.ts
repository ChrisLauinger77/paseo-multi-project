import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The full ref of the branch checked out in a directory. Null for a detached HEAD or when Git
 * cannot read the directory. The refs/heads/ prefix makes Paseo use the local branch, including
 * unpushed commits, where a bare name can resolve to the remote one.
 */
export async function currentBranchRef(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["symbolic-ref", "--quiet", "HEAD"], {
      cwd,
      timeout: 5000,
      windowsHide: true,
    });
    const ref = stdout.trim();
    return ref.startsWith("refs/heads/") ? ref : null;
  } catch {
    return null;
  }
}
