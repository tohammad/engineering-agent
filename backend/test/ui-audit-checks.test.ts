import assert from "node:assert/strict";
import test from "node:test";
import { applyFixes, scanStyle, summarize } from "../src/features/ui-audit/detectors.js";
import { checkGates, defaultGuardrails, exportsOf, fingerprint, globToRegExp, packageImports, violatingFiles } from "../src/features/ui-audit/gates.js";
import { parseStyle } from "../src/features/ui-audit/style.js";
import { normalizeHex, parseTokens, rgbToHex, suggestColor } from "../src/features/ui-audit/tokens.js";
import { normalizeUiAudit } from "../src/platform/policy/ui-audit.js";

const tokensCss = `:root {
  --blue-60: #0f62fe; --gray-10: #f4f4f4; --gray-20: #e0e0e0; --gray-100: #161616; --red-60: #da1e28;
  --interactive: #0049C0; --text-primary: var(--gray-100); --border-subtle: var(--gray-20);
  --spacing-01: 2px; --spacing-02: 4px; --spacing-03: 8px; --spacing-05: 16px; --spacing-06: 24px;
  --radius-sm: 4px; --radius-md: 8px;
  --font-sans: 'IBM Plex Sans', sans-serif;
  --type-body-01: 400 14px/20px var(--font-sans); --type-heading-03: 400 20px/28px var(--font-sans);
}`;
const tokens = parseTokens(tokensCss);
const definedInApp = new Set(tokens.map((token) => token.name));
const scan = (css: string, defined = definedInApp) => scanStyle("a.scss", css, { tokens, definedInApp: defined });

const policy = normalizeUiAudit({ repository: "service", ui_root: "ui", base_branches: ["feature/ui-*"], max_files: 3 })!;
const guards = { ...defaultGuardrails };

test("tokens are read with references followed, and colors are matched exactly or by nearest", () => {
  assert.equal(tokens.find((token) => token.name === "--text-primary")?.hex, "#161616");
  assert.equal(tokens.find((token) => token.name === "--spacing-03")?.px, 8);
  assert.equal(normalizeHex("#FFF"), "#ffffff");
  assert.equal(rgbToHex("rgba(224, 224, 224, 1)"), "#e0e0e0");
  assert.equal(rgbToHex("rgba(0,0,0,.5)"), null);
  assert.deepEqual(suggestColor(tokens, "#0049c0"), { token: "--interactive", exact: true, distance: 0 });
  assert.equal(suggestColor(tokens, "#161616")!.token, "--text-primary", "a semantic token is preferred to the primitive");
  const near = suggestColor(tokens, "#0f60fa")!;
  assert.equal(near.exact, false);
  assert.equal(near.token, "--blue-60");
});

test("the stylesheet reader finds declarations, their selectors, lines and places, through Sass nesting, comments and data urls", () => {
  const css = `$brand: #0049c0; // brand\n@mixin pad($x) { padding: $x; }\n.card { color: #161616; /* note */ background: url(data:image/png;base64,AAA=);\n  &:hover { color: red; }\n  .t, .s { font-size: 14px; }\n}\n@keyframes spin { from { opacity: 0 } }`;
  const parsed = parseStyle(css);
  const get = (property: string, selector = "") => parsed.declarations.find((item) => item.property === property && (!selector || item.selector === selector))!;
  assert.equal(get("color", ".card").line, 3);
  assert.equal(css.slice(get("color", ".card").offset, get("color", ".card").offset + 7), "#161616");
  assert.equal(get("color", ".card:hover").value, "red");
  assert.equal(get("font-size").selector, ".card .t, .card .s");
  assert.match(get("background").value, /^url\(data:image\/png;base64,AAA=\)$/);
  assert.deepEqual([...parsed.definitions].sort(), ["keyframes:spin", "mixin:pad", "var:$brand"]);
  assert.ok(parsed.selectors.has(".card") && parsed.selectors.has(".s"));
});

test("departures from the design system are found, with a scripted fix only where it changes nothing on screen", () => {
  const css = `.a { color: #161616; border: 1px solid #e0e0e0; background: #0f60fa; margin: 10px 16px; padding: 8px; font-family: Arial; font-weight: 700; border-radius: 6px; font-size: 15px; }
.btn:disabled { opacity: .5; pointer-events: none; }
.b:focus { outline: none; }
.c { color: darken(#161616, 10%); box-shadow: 0 0 2px #161616; }
$grey: #e0e0e0;`;
  const findings = scan(css);
  const rules = summarize(findings);
  assert.equal(rules["raw-color"], 6);
  assert.equal(rules["off-scale-spacing"], 1);
  assert.equal(rules["font-family"], 1);
  assert.equal(rules["font-weight"], 1);
  assert.equal(rules.radius, 1);
  assert.equal(rules["font-size"], 1);
  assert.equal(rules["disabled-opacity"], 1);
  assert.equal(rules["disabled-pointer-events"], 1);
  assert.equal(rules["outline-removed"], 1);
  const fixable = findings.filter((finding) => finding.fix);
  // Only the two exact colors written plainly: not the near one, not inside darken(), and not the Sass variable.
  assert.deepEqual(fixable.map((finding) => finding.fix!.to).sort(), ["var(--border-subtle)", "var(--text-primary)", "var(--text-primary)"].sort());
  const fixed = applyFixes(css, findings);
  assert.equal(fixed.applied, 3);
  assert.match(fixed.text, /color: var\(--text-primary\); border: 1px solid var\(--border-subtle\); background: #0f60fa/);
  assert.match(fixed.text, /darken\(#161616, 10%\)/);
  assert.match(fixed.text, /\$grey: #e0e0e0;/);
});

test("a token the application does not define is not used by a script, because the value would be empty", () => {
  const findings = scan(".a { color: #161616 }", new Set());
  assert.equal(findings.length, 1);
  assert.equal(findings[0].fix, undefined);
  assert.match(findings[0].message, /not defined in the application/);
});

test("a fingerprint ignores classes, styles, labels, whitespace and style imports, and notices anything else", () => {
  const original = `import React from 'react';\nimport './A.scss';\nexport default function A({ ok, onSave }) {\n  return (<div className="a" style={{ color: 'red' }}>\n    <button type="button" disabled={!ok} onClick={onSave} aria-label="Save">Save</button>\n  </div>);\n}`;
  const dressed = `import React from 'react';\nimport './A.scss';\nimport './More.scss';\nexport default function A({ ok, onSave }) {\n  return (\n    <div className={cx('b', { c: ok })}>\n      <button className="btn" type="button" disabled={!ok} onClick={onSave} aria-label="Save changes">\n        Save\n      </button>\n    </div>\n  );\n}`;
  assert.equal(fingerprint("A.js", original), fingerprint("A.js", dressed.replace("cx('b', { c: ok })", "'b'")));
  for (const changed of [
    original.replace("disabled={!ok}", "disabled={false}"),
    original.replace("onClick={onSave}", "onClick={() => onSave()}"),
    original.replace(">Save<", ">Submit<"),
    original.replace("<button", "<a"),
    original.replace("type=\"button\"", "type=\"submit\""),
    original.replace("return (", "console.log(1); return ("),
    original.replace("export default function A", "export function A"),
  ]) assert.notEqual(fingerprint("A.js", original), fingerprint("A.js", changed));
});

test("package imports and exports are read", () => {
  const code = `import a from 'react';\nimport { B } from '@carbon/react';\nimport c from './c';\nconst d = require('lodash');\nexport const X = 1;\nexport default function Y() {}\nexport { Z } from './z';`;
  assert.deepEqual([...packageImports("a.js", code)].sort(), ["@carbon/react", "lodash", "react"]);
  assert.deepEqual([...exportsOf("a.js", code)].sort(), ["X", "Z", "default"]);
});

const file = (path: string, before: string, after: string, status: "M" | "A" | "D" | "R" = "M") => ({ path, status, before, after });
const byId = (gates: ReturnType<typeof checkGates>, id: string) => gates.find((gate) => gate.id === id)!;

test("the gates pass a change that only re-dresses a stylesheet, and catch one that goes beyond", () => {
  const good = checkGates({ policy, guardrails: guards, files: [file("ui/src/a/A.scss", ".card { color: #161616; padding: 10px; }", ".card { color: var(--text-primary); padding: 8px; }")] });
  assert.ok(good.every((gate) => gate.passed), JSON.stringify(good.filter((gate) => !gate.passed)));

  const hidden = checkGates({ policy, guardrails: guards, files: [file("ui/src/a/A.scss", ".card { color: red; }", ".card { color: red; display: none; }")] });
  assert.equal(byId(hidden, "functional").passed, false);
  assert.match(byId(hidden, "functional").violations[0].reason, /display/);

  const removed = checkGates({ policy, guardrails: guards, files: [file("ui/src/a/A.scss", ".card { color: red; } .keep { color: blue; } $x: 1;", ".card { color: red; }")] });
  assert.equal(byId(removed, "breaking").passed, false);
  assert.match(byId(removed, "breaking").violations.map((item) => item.reason).join(" "), /\.keep.*\$x|\$x.*\.keep/s);

  const library = checkGates({ policy, guardrails: guards, files: [file("ui/src/a/A.scss", "@import '~old-lib/x'; .a{}", "@import '~new-lib/x'; .a{}")] });
  assert.equal(byId(library, "library").passed, false);
});

test("the scope gate refuses packages, lockfiles, tests, configuration, other folders, deletions and component files unless markup is allowed", () => {
  const files = [
    file("ui/package.json", "{}", "{ }"),
    file("ui/package-lock.json", "{}", "{ }"),
    file("ui/src/a/A.test.js", "x", "y"),
    file("ui/craco.config.js", "x", "y"),
    file("server/x.scss", "a", "b"),
    file("ui/src/a/Gone.scss", ".a{}", "", "D"),
    file("ui/src/a/Comp.js", "export default 1;", "export default 2;"),
    file("ui/src/a/New.js", "", "export default 1;", "A"),
  ];
  const result = checkGates({ policy, guardrails: guards, files });
  const refused = new Set(byId(result, "scope").violations.map((item) => item.file));
  for (const path of files.map((item) => item.path)) assert.ok(refused.has(path), `${path} should be refused`);
  assert.equal(byId(result, "size").passed, false, "more than max_files");
  const markup = checkGates({ policy, guardrails: { ...guards, markup: true }, files: [file("ui/src/a/Comp.js", "export default function C(){return <div className=\"a\">x</div>}", "export default function C(){return <div className=\"b\" style={{margin: 8}}>x</div>}")] });
  assert.ok(markup.every((gate) => gate.passed), JSON.stringify(markup.filter((gate) => !gate.passed)));
  const behaviour = checkGates({ policy, guardrails: { ...guards, markup: true }, files: [file("ui/src/a/Comp.js", "export default function C(){return <div>x</div>}", "export default function C(){return <div onClick={go}>x</div>}")] });
  assert.equal(byId(behaviour, "functional").passed, false);
  const swapped = checkGates({ policy, guardrails: { ...guards, markup: true }, files: [file("ui/src/a/Comp.js", "import {Button} from 'old-ui';\nexport default function C(){return <Button/>}", "import {Button} from 'new-ui';\nexport default function C(){return <Button/>}")] });
  assert.equal(byId(swapped, "library").passed, false);
});

test("a guardrail turned off is not enforced, but scope and size always are", () => {
  const files = [file("ui/src/a/A.scss", ".a { display: block; } .keep{}", ".a { display: none; }")];
  const relaxed = checkGates({ policy, guardrails: { ...guards, noFunctionalChanges: false, noBreakingChanges: false }, files });
  assert.equal(byId(relaxed, "functional").enabled, false);
  assert.ok(relaxed.every((gate) => gate.passed));
  const manifest = checkGates({ policy, guardrails: { ...guards, noLibraryChanges: false }, files: [file("ui/package.json", "{}", "{ }")] });
  assert.equal(byId(manifest, "scope").passed, false);
});

test("the files to put back are the ones with a violation, with the reasons", () => {
  const result = checkGates({ policy, guardrails: guards, files: [file("ui/src/a/Ok.scss", ".a{color:red}", ".a{color:blue}"), file("ui/src/a/Bad.scss", ".a{color:red}", ".a{color:red;display:none}")] });
  const back = violatingFiles(result);
  assert.deepEqual([...back.keys()], ["ui/src/a/Bad.scss"]);
  assert.match(back.get("ui/src/a/Bad.scss")![0], /No functional changes/);
});

test("globs and the policy are read, and a mistake in the policy is an error", () => {
  assert.ok(globToRegExp("**/package.json").test("ui/package.json"));
  assert.ok(globToRegExp("ui/src/**").test("ui/src/a/b/c.scss"));
  assert.ok(!globToRegExp("ui/src/*.scss").test("ui/src/a/b.scss"));
  assert.throws(() => normalizeUiAudit({ base_branches: ["x"] }), /needs repository/);
  assert.throws(() => normalizeUiAudit({ repository: "r" }), /needs base_branches/);
  assert.throws(() => normalizeUiAudit({ repository: "r", base_branches: ["x"], branch_prefix: "no-slash" }), /must end with a slash/);
  assert.equal(normalizeUiAudit({ repository: "r", base_branches: ["x"] })!.branchPrefix, "ui-design-audit/");
});
