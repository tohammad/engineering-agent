import { execFile } from "node:child_process";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs git in a directory without a shell, and never waits for a password or a prompt. */
export function git(dir: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile("git", ["-C", dir, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout).trim(), stderr: String(stderr).trim() });
    });
  });
}

/** Like git, but a failure is an error that names the command. */
export async function gitOrThrow(dir: string, args: string[], what: string) {
  const result = await git(dir, args);
  if (result.code !== 0) throw new Error(`${what} failed in ${dir}: ${result.stderr || result.stdout || `git exited ${result.code}`}`);
  return result.stdout;
}

/** Whether origin has this branch, asked of a checkout. Null when the remote cannot be asked, so nothing is assumed. */
export async function branchOnRemote(dir: string, branch: string): Promise<boolean | null> {
  const result = await git(dir, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`]);
  return result.code === 0 ? true : result.code === 2 ? false : null;
}
