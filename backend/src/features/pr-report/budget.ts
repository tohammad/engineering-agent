export interface OmittedFile {
  path: string;
  reason: "generated or lock file" | "binary" | "too large, partly shown" | "over the size budget";
}

const noise = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|uv\.lock|go\.sum|Cargo\.lock|composer\.lock)$|\.min\.(js|css)$|\.map$|\.snap$|(^|\/)(dist|build|vendor|node_modules)\//;

/** The diff split into its files, each with the path it ends up at. */
export function splitDiff(diff: string) {
  const chunks = diff.split(/^(?=diff --git )/m).filter((chunk) => chunk.startsWith("diff --git "));
  return chunks.map((text) => {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text);
    return { path: header ? header[2] : "(unknown)", text };
  });
}

/**
 * The part of the diff the agent reads. Lock files, generated output, and binary files are left out, a very large file
 * is cut, and files that would not fit are listed instead. The reviewer sees what was left out.
 */
export function budgetDiff(diff: string, options: { maxChars?: number; perFile?: number } = {}) {
  const maxChars = options.maxChars ?? 120_000;
  const perFile = options.perFile ?? 30_000;
  const omitted: OmittedFile[] = [];
  const shown: string[] = [];
  let used = 0;
  for (const file of splitDiff(diff)) {
    if (noise.test(file.path)) {
      omitted.push({ path: file.path, reason: "generated or lock file" });
      continue;
    }
    if (/^Binary files? .* (differ|changed)/m.test(file.text) && !file.text.includes("@@")) {
      omitted.push({ path: file.path, reason: "binary" });
      continue;
    }
    let text = file.text;
    if (text.length > perFile) {
      text = `${text.slice(0, perFile)}\n... [${file.path}: ${text.length - perFile} more characters not shown]\n`;
      omitted.push({ path: file.path, reason: "too large, partly shown" });
    }
    if (used + text.length > maxChars) {
      omitted.push({ path: file.path, reason: "over the size budget" });
      continue;
    }
    shown.push(text);
    used += text.length;
  }
  return { text: shown.join(""), omitted };
}
