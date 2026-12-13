import ts from "typescript";

import type { UiAuditPolicy } from "../../platform/policy/ui-audit.js";
import { parseStyle } from "./style.js";

/** A file the audit changed, with what it was and what it is. */
export interface ChangedFile {
  path: string;
  status: "M" | "A" | "D" | "R";
  before?: string;
  after?: string;
}

/** The guardrails of an audit. The three that protect behaviour are on unless the policy lets a person turn one off for an audit. */
export interface Guardrails {
  /** true: component files (markup) may change, in presentation only. false: stylesheets only. */
  markup: boolean;
  /** No new, removed or swapped library: the packages and lockfiles are untouched and no file's package imports change. */
  noLibraryChanges: boolean;
  /** Nothing a user does or sees changes except how it looks: no logic, no structure, no attribute but a presentational one. */
  noFunctionalChanges: boolean;
  /** Nothing others depend on goes away: no class, id, Sass name, export or file removed or renamed. */
  noBreakingChanges: boolean;
}

export const defaultGuardrails: Guardrails = { markup: false, noLibraryChanges: true, noFunctionalChanges: true, noBreakingChanges: true };

export interface GateResult {
  id: "scope" | "library" | "functional" | "breaking" | "size";
  title: string;
  /** What it proves, in a sentence. */
  proves: string;
  enabled: boolean;
  passed: boolean;
  checked: number;
  violations: Array<{ file: string; reason: string }>;
}

/** Paths that never change in an audit, whatever the policy says: packages, locks, tests, configuration, secrets. */
export const neverChange = [
  "**/package.json", "**/package-lock.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/npm-shrinkwrap.json", "**/.npmrc", "**/.yarnrc*",
  "**/node_modules/**", "**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/__snapshots__/**", "**/*.snap", "**/cypress/**", "**/e2e/**",
  "**/.env", "**/.env.*", "**/*.config.js", "**/*.config.cjs", "**/*.config.mjs", "**/craco.config.js", "**/.eslintrc*", "**/eslint.config.*",
  "**/Dockerfile*", "**/*.dockerfile", "**/patches/**", "**/public/**", "**/*.json", "**/.github/**", "**/bitbucket-pipelines.yml",
];

export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        out += "(?:.*/)?";
        index += 2;
      } else {
        out += ".*";
        index += 1;
      }
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

const matches = (path: string, globs: string[]) => globs.some((glob) => globToRegExp(glob).test(path));
const extensionOf = (path: string) => (/\.[A-Za-z0-9]+$/.exec(path)?.[0] ?? "").toLowerCase();

/** What a component may change in an audit: how it is dressed. Everything else about it is behaviour or structure. */
const presentationalAttributes = new Set(["className", "style", "aria-label", "aria-labelledby", "aria-describedby", "alt"]);
const styleImport = /\.(s?css|sass|less)$/i;

function scriptKind(file: string) {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/**
 * The code of a component without its dressing: its syntax tree written out, leaving out className, style and the accessible-name attributes,
 * whitespace between tags, comments and the imports of stylesheets. Two versions with the same fingerprint do exactly the same and show the
 * same things; they differ only in classes, styles and labels.
 */
export function fingerprint(file: string, text: string): string {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && presentationalAttributes.has(node.name.getText(source))) return;
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && styleImport.test(node.moduleSpecifier.text)) return;
    if (ts.isJsxText(node)) {
      const collapsed = node.text.replace(/\s+/g, " ").trim();
      if (collapsed) out.push(`T(${collapsed})`);
      return;
    }
    const kind = ts.SyntaxKind[node.kind];
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      out.push(`${kind}(${node.text})`);
      return;
    }
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isRegularExpressionLiteral(node)) {
      out.push(`${kind}(${(node as ts.StringLiteral).text}${ts.isRegularExpressionLiteral(node) ? (node as ts.RegularExpressionLiteral).text : ""})`);
      return;
    }
    out.push(`${kind}(`);
    ts.forEachChild(node, visit);
    out.push(")");
  };
  visit(source);
  return out.join("");
}

/** The packages a component file imports or requires: anything that is not a path in the project. */
export function packageImports(file: string, text: string): Set<string> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const found = new Set<string>();
  const isPackage = (specifier: string) => !/^(\.|\/|~\/|@\/|src\/)/.test(specifier) && !styleImport.test(specifier);
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && isPackage(node.moduleSpecifier.text)) found.add(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && isPackage(node.arguments[0].text)) found.add(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What a file offers others: its exports. */
export function exportsOf(file: string, text: string): Set<string> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const names = new Set<string>();
  const hasExport = (node: ts.Node) => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement)) names.add("default");
    else if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) names.add(element.name.text);
      else names.add("*");
    } else if (hasExport(statement)) {
      const isDefault = ts.getModifiers(statement as ts.HasModifiers)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
      if (isDefault) names.add("default");
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) names.add(statement.name.text);
    }
  }
  return names;
}

/** Properties that decide what a person can do or see, not how it is dressed: changing one can hide a control, block a click or move it. */
const behaviouralProperties = new Set(["display", "visibility", "pointer-events", "content", "position", "overflow", "overflow-x", "overflow-y", "z-index", "user-select", "float", "clip", "clip-path", "appearance", "resize"]);

/** The declarations of a stylesheet that are behavioural, as selector|property|value, with opacity: 0 (which hides) counted. */
function behavioural(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const declaration of parseStyle(text).declarations) {
    const hides = declaration.property === "opacity" && Number(declaration.value) === 0;
    if (!behaviouralProperties.has(declaration.property) && !hides) continue;
    const key = `${declaration.selector}|${declaration.property}`;
    if (!out.has(key)) out.set(key, new Set());
    out.get(key)!.add(declaration.value.replace(/\s+/g, " "));
  }
  return out;
}

const importsOfStyle = (text: string) => new Set([...text.matchAll(/@(?:import|use|forward)\s+["']([^"']+)["']/g)].map((match) => match[1]).filter((specifier) => /^~|^[@a-z]/i.test(specifier) && !/^(\.|\/|sass:)/.test(specifier)));

/**
 * Looks at what an audit changed and says, file by file, whether it stayed inside the guardrails. It looks at the diff, so it does not depend on the
 * agent having obeyed. A file with a violation is reverted by the caller; the others stay.
 */
export function checkGates(options: { policy: UiAuditPolicy; guardrails: Guardrails; files: ChangedFile[]; /** The part of the interface this audit was asked to cover: paths or globs from the repository root. A change outside it is refused. */ scope?: string[] }): GateResult[] {
  const { policy, guardrails, files } = options;
  const inScope = (path: string) => !options.scope?.length || options.scope.some((item) => (/[*?]/.test(item) ? globToRegExp(item).test(path) : path === item || path.startsWith(`${item.replace(/\/+$/, "")}/`)));
  const allow = policy.allow.length ? policy.allow : [`${policy.uiRoot}/src/**`];
  const deny = [...neverChange, ...policy.deny];
  const gate = (id: GateResult["id"], title: string, proves: string, enabled: boolean): GateResult => ({ id, title, proves, enabled, passed: true, checked: 0, violations: [] });
  const scope = gate("scope", "Only the files it may change", "Every changed file is inside the allowed area, is a file of an allowed type, and none is a package, a lockfile, a test or a configuration file. Nothing is deleted or renamed.", true);
  const library = gate("library", "No library changes", "No package, lockfile or configuration changed, and no changed file imports a package it did not before or stops importing one.", guardrails.noLibraryChanges);
  const functional = gate("functional", "No functional changes", "Every changed component has the same code, tags, text and attributes as before apart from classes, styles and labels; no changed stylesheet changes what is shown, hidden, positioned or clickable.", guardrails.noFunctionalChanges);
  const breaking = gate("breaking", "No breaking changes", "Every class, id, Sass variable, mixin and keyframe a stylesheet had it still has, every export a component had it still has, and no file was removed or renamed.", guardrails.noBreakingChanges);
  const size = gate("size", "A change of a reasonable size", `At most ${policy.maxFiles} files changed.`, true);
  const flag = (target: GateResult, file: string, reason: string) => {
    target.passed = false;
    target.violations.push({ file, reason });
  };

  for (const file of files) {
    const extension = extensionOf(file.path);
    const isStyle = policy.styleExtensions.includes(extension);
    const isMarkup = policy.markupExtensions.includes(extension);
    scope.checked += 1;
    if (file.status === "D" || file.status === "R") flag(scope, file.path, `A file was ${file.status === "D" ? "deleted" : "renamed"}. Other files may import it.`);
    else if (!matches(file.path, allow)) flag(scope, file.path, `It is outside the allowed area (${allow.join(", ")}).`);
    else if (!inScope(file.path)) flag(scope, file.path, `It is outside the scope of this audit (${options.scope!.join(", ")}).`);
    else if (matches(file.path, deny)) flag(scope, file.path, "It is a package, lockfile, test, configuration or other file that an audit may never change.");
    else if (!isStyle && !(isMarkup && guardrails.markup)) flag(scope, file.path, isMarkup ? "It is a component file, and this audit may change stylesheets only." : `Files of type ${extension || "(none)"} are not part of an audit.`);
    else if (file.status === "A" && !isStyle) flag(scope, file.path, "A new component file would add behaviour. Only a new stylesheet may be added.");

    if (file.status === "D" || file.status === "R") {
      if (guardrails.noBreakingChanges) flag(breaking, file.path, "A file was removed or renamed, so anything that imports it breaks.");
      continue;
    }
    const before = file.before ?? "";
    const after = file.after ?? "";
    if (isStyle) {
      if (guardrails.noLibraryChanges) {
        library.checked += 1;
        const a = importsOfStyle(before);
        const b = importsOfStyle(after);
        for (const name of new Set([...a, ...b])) if (a.has(name) !== b.has(name)) flag(library, file.path, `The stylesheet ${b.has(name) ? "now imports" : "no longer imports"} ${name}.`);
      }
      if (guardrails.noFunctionalChanges) {
        functional.checked += 1;
        const was = behavioural(before);
        const now = behavioural(after);
        for (const key of new Set([...was.keys(), ...now.keys()])) {
          const left = [...(was.get(key) ?? [])].sort().join(" | ");
          const right = [...(now.get(key) ?? [])].sort().join(" | ");
          if (left !== right) flag(functional, file.path, `${key.replace("|", " { ")}: ${left || "(not set)"} became ${right || "(not set)"} }. It can change what is shown, hidden or clickable.`);
        }
      }
      if (guardrails.noBreakingChanges) {
        breaking.checked += 1;
        const a = parseStyle(before);
        const b = parseStyle(after);
        for (const selector of a.selectors) if (!b.selectors.has(selector)) flag(breaking, file.path, `${selector} is no longer used in this stylesheet. Components or tests may rely on it.`);
        for (const name of a.definitions) if (!b.definitions.has(name)) flag(breaking, file.path, `${name.replace(":", " ")} is no longer defined. Other stylesheets may use it.`);
      }
    } else if (isMarkup) {
      let before1 = "";
      let after1 = "";
      try {
        before1 = fingerprint(file.path, before);
        after1 = fingerprint(file.path, after);
      } catch (error) {
        flag(functional, file.path, `It could not be read to compare (${error instanceof Error ? error.message : String(error)}).`);
        continue;
      }
      if (guardrails.noFunctionalChanges) {
        functional.checked += 1;
        if (before1 !== after1) flag(functional, file.path, "The component's code, tags, text or attributes changed beyond classes, styles and labels.");
      }
      if (guardrails.noLibraryChanges) {
        library.checked += 1;
        const a = packageImports(file.path, before);
        const b = packageImports(file.path, after);
        for (const name of new Set([...a, ...b])) if (a.has(name) !== b.has(name)) flag(library, file.path, `It ${b.has(name) ? "now imports" : "no longer imports"} the package ${name}.`);
      }
      if (guardrails.noBreakingChanges) {
        breaking.checked += 1;
        const a = exportsOf(file.path, before);
        const b = exportsOf(file.path, after);
        for (const name of a) if (!b.has(name)) flag(breaking, file.path, `It no longer exports ${name}.`);
      }
    }
  }
  size.checked = files.length;
  if (files.length > policy.maxFiles) flag(size, "(all)", `${files.length} files changed, more than the ${policy.maxFiles} allowed.`);
  return [scope, library, functional, breaking, size];
}

/** The files with a violation in any gate, with why, so they can be put back. The size gate belongs to the whole change, not to a file. */
export function violatingFiles(gates: GateResult[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const gate of gates) {
    if (!gate.enabled && gate.id !== "scope" && gate.id !== "size") continue;
    for (const violation of gate.violations) {
      if (violation.file === "(all)") continue;
      out.set(violation.file, [...(out.get(violation.file) ?? []), `${gate.title}: ${violation.reason}`]);
    }
  }
  return out;
}
