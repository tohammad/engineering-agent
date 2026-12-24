import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Added and removed lines of a unified diff, not counting the file headers. */
export function countChanges(diff: string) {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

/** A unified diff of one file, with the git headers a reviewer expects, from the text before and after. Null before or after means the file did not exist. */
export function unifiedDiff(filePath: string, before: string | null, after: string | null): Promise<string> {
  if (before !== null && /\0/.test(before)) return Promise.resolve(`Binary file ${filePath} changed\n`);
  if (after !== null && /\0/.test(after)) return Promise.resolve(`Binary file ${filePath} changed\n`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-diff-"));
  const left = path.join(dir, "before");
  const right = path.join(dir, "after");
  fs.writeFileSync(left, before ?? "");
  fs.writeFileSync(right, after ?? "");
  return new Promise((resolve, reject) => {
    // git diff --no-index exits 1 when the files differ.
    execFile("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "-U3", "--", left, right], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      fs.rmSync(dir, { recursive: true, force: true });
      const code = error ? (error as { code?: number }).code : 0;
      if (code !== 0 && code !== 1) return reject(error);
      const hunks = stdout.slice(stdout.indexOf("@@"));
      const header = [
        `diff --git a/${filePath} b/${filePath}`,
        before === null ? "new file mode 100644" : after === null ? "deleted file mode 100644" : "",
        `--- ${before === null ? "/dev/null" : `a/${filePath}`}`,
        `+++ ${after === null ? "/dev/null" : `b/${filePath}`}`,
      ].filter(Boolean);
      resolve(stdout.includes("@@") ? `${header.join("\n")}\n${hunks}` : "");
    });
  });
}

/** One file's hunks from a host that returns them without git headers, such as GitLab. */
export function withGitHeaders(oldPath: string, newPath: string, hunks: string, status: "added" | "deleted" | "modified" | "renamed") {
  return [
    `diff --git a/${oldPath} b/${newPath}`,
    status === "added" ? "new file mode 100644" : status === "deleted" ? "deleted file mode 100644" : "",
    `--- ${status === "added" ? "/dev/null" : `a/${oldPath}`}`,
    `+++ ${status === "deleted" ? "/dev/null" : `b/${newPath}`}`,
    hunks.replace(/\n$/, ""),
  ]
    .filter((line, index) => line !== "" || index > 3)
    .join("\n");
}
