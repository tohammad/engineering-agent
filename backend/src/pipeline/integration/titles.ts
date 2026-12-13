/**
 * Test titles from a runner's own output, for suites that have no machine-readable report. Mocha's spec reporter and
 * Jest's verbose reporter mark a passing test with a check and a failing one with a cross or a number.
 */
export interface TitleCollector {
  line(text: string): void;
  /** Call after the last chunk, so a final line with no newline is read. */
  end(): void;
  passed: string[];
  failed: string[];
}

const pass = /^\s*(?:✔|✓|√|PASS)\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?\s*$/;
const fail = /^\s*(?:✕|✗|×|\d+\))\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?\s*$/;

export function titleCollector(): TitleCollector {
  const passed: string[] = [];
  const failed: string[] = [];
  let carry = "";
  const read = (raw: string) => {
    const text = raw.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\r$/, "");
    const ok = text.match(pass);
    if (ok && !/^\s*PASS\s+\S+\.(?:js|ts|jsx|tsx)\b/.test(text)) return void passed.push(ok[1]);
    const bad = text.match(fail);
    if (bad) failed.push(bad[1]);
  };
  return {
    passed,
    failed,
    line: (chunk: string) => {
      const parts = (carry + chunk).split("\n");
      carry = parts.pop() ?? "";
      for (const part of parts) read(part);
    },
    end: () => {
      if (carry) read(carry);
      carry = "";
    },
  };
}

/** A pattern of file globs, such as ui/** or node/api/*.js, as a regular expression over a repository-relative path. */
export function globToRegExp(glob: string) {
  const source = glob
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/[.+^${}()|[\]]/g, "\\$&")
    .replace(/\*\*\//g, "\u0000")
    .replace(/\*\*/g, "\u0001")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, "(?:.*/)?")
    .replace(/\u0001/g, ".*");
  return new RegExp(`^${source}$`);
}

export function matchesAny(globs: string[], file: string) {
  const path = file.replace(/\\/g, "/").replace(/^\.\//, "");
  return globs.some((glob) => globToRegExp(glob).test(path));
}
