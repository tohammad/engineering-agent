import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DesignLinks, designFile, designOverview, designRoot, storageShim, withStorageShim } from "../src/features/design-system/index.js";

function makeSystem() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-"));
  const folder = path.join(root, "design", "customer-ds");
  fs.mkdirSync(path.join(folder, "components", "Button"), { recursive: true });
  fs.mkdirSync(path.join(folder, "preview"), { recursive: true });
  fs.writeFileSync(path.join(folder, "README.md"), "# Test design system\n\nHello.\n");
  fs.writeFileSync(path.join(folder, "colors_and_type.css"), ":root { --gray-20: #e0e0e0; --border-subtle: var(--gray-20); --spacing-03: 8px; }\n");
  fs.writeFileSync(path.join(folder, "components/Button/button.html"), "<html></html>");
  fs.writeFileSync(path.join(folder, "components/Button/button.html:Zone.Identifier"), "x");
  fs.writeFileSync(path.join(folder, "preview/card.html"), "<html></html>");
  fs.writeFileSync(path.join(folder, "Disabled button - Claude Code prompt.md"), "# prompt");
  fs.writeFileSync(path.join(folder, "_ds_manifest.json"), JSON.stringify({ components: [{ name: "Button", sourcePath: "components/Button/Button.jsx" }, { name: "ICON_PATHS", sourcePath: "x" }], cards: [{ path: "preview/card.html", name: "Card", group: "Colors", viewport: "700x200", subtitle: "s" }] }));
  fs.writeFileSync(path.join(root, "secret.txt"), "outside");
  return { root, folder, app: { dir: root, policy: {} } as any };
}

test("the design system folder is found, read, and shown with tokens, components, cards and recipes", () => {
  const { folder, app } = makeSystem();
  assert.equal(designRoot(app), folder);
  const overview = designOverview(folder);
  assert.equal(overview.name, "Test design system");
  assert.equal(overview.tokens.find((token) => token.name === "--border-subtle")?.hex, "#e0e0e0");
  assert.deepEqual(overview.components, [{ name: "Button", page: "components/Button/button.html" }]);
  assert.equal(overview.cards[0].path, "preview/card.html");
  assert.deepEqual(overview.recipes, [{ name: "Disabled button", path: "Disabled button - Claude Code prompt.md" }]);
});

test("a file outside the folder, a hidden or Windows marker file, an unlisted type and a missing file are never served", () => {
  const { folder } = makeSystem();
  assert.ok(designFile(folder, "preview/card.html"));
  assert.ok(designFile(folder, "colors_and_type.css"));
  assert.equal(designFile(folder, "../secret.txt"), null);
  assert.equal(designFile(folder, "preview/../../secret.txt"), null);
  assert.equal(designFile(folder, "%2e%2e/secret.txt"), null);
  assert.equal(designFile(folder, "components/Button/button.html:Zone.Identifier"), null);
  assert.equal(designFile(folder, "missing.html"), null);
  fs.writeFileSync(path.join(folder, "tool.sh"), "x");
  assert.equal(designFile(folder, "tool.sh"), null);
  assert.equal(designFile(folder, "preview/%00.html"), null);
});

test("a link to the design files opens one application's files for an hour, and a changed or old token is refused", () => {
  const links = new DesignLinks(fs.mkdtempSync(path.join(os.tmpdir(), "links-")));
  const now = Date.now();
  const token = links.issue("acme", now);
  assert.equal(links.verify(token, now + 1000), "acme");
  assert.equal(links.verify(token, now + 3_700_000), null, "expired");
  assert.equal(links.verify(token.replace("acme", "other"), now), null, "another application's name");
  assert.equal(links.verify(token.slice(0, -2) + "00", now), null, "a changed signature");
  assert.equal(links.verify("nonsense", now), null);
  const other = new DesignLinks(fs.mkdtempSync(path.join(os.tmpdir(), "links-")));
  assert.equal(other.verify(token, now), null, "signed with another install's key");
});

test("a page's storage shim goes in front of its own scripts, and only the page is changed", () => {
  const page = withStorageShim("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><script src=\"a.js\"></script></head><body></body></html>");
  assert.ok(page.indexOf(storageShim) < page.indexOf("a.js"), "before the page's own script");
  assert.ok(withStorageShim("<p>no head</p>").startsWith(storageShim));
  // The shim gives a page without storage an in-memory one, and leaves a page that has storage alone.
  const run = (hasStorage: boolean) => {
    const fake: any = {};
    if (hasStorage) fake.localStorage = { getItem: () => "real" };
    else Object.defineProperty(fake, "localStorage", { get() { throw new Error("denied"); }, configurable: true });
    new Function("window", storageShim.replace(/^<script>|<\/script>$/g, ""))(fake);
    return fake;
  };
  const without = run(false);
  without.localStorage.setItem("theme", "dark");
  assert.equal(without.localStorage.getItem("theme"), "dark");
  assert.equal(without.localStorage.getItem("other"), null);
  assert.equal(run(true).localStorage.getItem("anything"), "real");
});
