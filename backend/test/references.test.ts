import assert from "node:assert/strict";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { designPromptSection, loadDesignSystem } from "../src/pipeline/design/index.js";
import { checkReferenceUrl, fetchReference, isPublicAddress, ReferenceFetchError } from "../src/features/references/fetch.js";
import { listReferences, referenceFile, referencesProblem, saveReference } from "../src/features/references/library.js";
import { referenceRoutes } from "../src/interfaces/server/routes/references.js";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "refs-"));

test("only addresses on the public internet are public", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not an ip"]) assert.equal(isPublicAddress(ip), false, ip);
  assert.equal(isPublicAddress("172.32.0.1"), true, "just outside 172.16/12");
});

test("a link is refused before any request when it is not a public web page, and a login wall says what to do instead", () => {
  const refuse = (link: string, pattern: RegExp) => assert.throws(() => checkReferenceUrl(link), (error: unknown) => error instanceof ReferenceFetchError && pattern.test(error.message), link);
  refuse("not a link", /not a web address/);
  refuse("ftp://example.com/a.pdf", /Only http and https/);
  refuse("file:///etc/passwd", /Only http and https/);
  refuse("https://user:secret@example.com/a", /user name or password/);
  refuse("http://localhost/a", /not a public web address/);
  refuse("http://printer.local/a", /not a public web address/);
  refuse("http://127.0.0.1/a", /not a public web address/);
  refuse("http://169.254.169.254/latest/meta-data", /not a public web address/);
  refuse("http://[::1]/a", /not a public web address/);
  refuse("https://example.com:8443/a", /ordinary web ports/);
  // The two links in the request that started this.
  refuse("https://claude.ai/artifact/VwVh2PcswQAyoU4w7w63EE?sk=abc", /cannot open claude\.ai links[\s\S]*Download the file/);
  refuse("https://claude.ai/design/p/dda068e7?file=Supplier+Overview+AI+Risk.html", /cannot open claude\.ai links/);
  refuse("https://www.figma.com/file/abc", /Figma needs your login/);
  refuse("https://acme.atlassian.net/wiki/x", /Jira and Confluence need your login/);
  refuse("https://docs.google.com/document/d/1", /Google Docs and Drive need your login/);
  assert.equal(checkReferenceUrl("https://example.com/spec.html").hostname, "example.com");
  assert.equal(checkReferenceUrl("http://example.com/a").port, "");
});

test("a name that resolves to a private address is refused at connection time, so a DNS trick does not get through", async () => {
  const original = dns.lookup;
  (dns as unknown as { lookup: unknown }).lookup = (_host: string, options: unknown, callback: (error: null, addresses: unknown) => void) => callback(null, [{ address: "127.0.0.1", family: 4 }]);
  try {
    await assert.rejects(fetchReference("http://looks-public.example.com/secret"), (error: unknown) => error instanceof ReferenceFetchError && /not a public web address/.test(error.message));
  } finally {
    (dns as unknown as { lookup: unknown }).lookup = original;
  }
});

interface Seen {
  headers: http.IncomingHttpHeaders;
  url: string;
}

async function site(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ headers: req.headers, url: req.url ?? "" });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const article = `<html><head><title>Spec</title></head><body><h1>Supplier overview</h1><p>${"The overview shows the supplier's risk level, its drivers and the actions a buyer can take. ".repeat(6)}</p></body></html>`;

test("a public page is fetched, named, and sent no cookies, credentials or referrer", async () => {
  const s = await site((req, res) => {
    if (req.url === "/spec") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return void res.end(article);
    }
    if (req.url === "/readme.md") {
      res.writeHead(200, { "Content-Type": "text/markdown" });
      return void res.end("# Notes\nA note.");
    }
    if (req.url === "/download") {
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="Design Spec.pdf"' });
      return void res.end("%PDF-1.4 fake");
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const page = await fetchReference(`${s.base}/spec`, { allowPrivate: true });
    assert.equal(page.name, "spec.html");
    assert.equal(page.type, "text/html");
    assert.match(page.data.toString(), /Supplier overview/);
    assert.equal((await fetchReference(`${s.base}/readme.md`, { allowPrivate: true })).name, "readme.md");
    assert.equal((await fetchReference(`${s.base}/download`, { allowPrivate: true })).name, "Design Spec.pdf", "the server's own file name wins");
    const sent = s.seen[0].headers;
    assert.equal(sent.cookie, undefined);
    assert.equal(sent.authorization, undefined);
    assert.equal(sent.referer, undefined);
    assert.match(String(sent["user-agent"]), /engineering-agent/);
    await assert.rejects(fetchReference(`${s.base}/missing`, { allowPrivate: true }), /no page at that address \(404\)/);
  } finally {
    await s.close();
  }
});

test("what cannot be used as context is refused with a reason", async () => {
  const s = await site((req, res) => {
    const routes: Record<string, [number, Record<string, string>, string | Buffer]> = {
      "/shell": [200, { "Content-Type": "text/html" }, '<html><body><div id="root"></div><script src="/app.js"></script></body></html>'],
      "/short": [200, { "Content-Type": "text/html" }, "<html><body><h1>Example Domain</h1><p>This domain is for use in examples.</p></body></html>"],
      "/zip": [200, { "Content-Type": "application/zip" }, "PK"],
      "/empty": [200, { "Content-Type": "text/html" }, ""],
      "/denied": [403, {}, "no"],
      "/error": [500, {}, "no"],
      "/big": [200, { "Content-Type": "text/plain" }, Buffer.alloc(3000, "a")],
      "/to-claude": [302, { Location: "https://claude.ai/artifact/abc" }, ""],
      "/to-ftp": [302, { Location: "ftp://example.com/x" }, ""],
      "/loop": [302, { Location: "/loop" }, ""],
    };
    const [status, headers, body] = routes[req.url ?? ""] ?? [404, {}, ""];
    res.writeHead(status, headers);
    res.end(body);
  });
  const fetchIt = (route: string, options = {}) => fetchReference(`${s.base}${route}`, { allowPrivate: true, ...options });
  try {
    await assert.rejects(fetchIt("/shell"), /builds its content with JavaScript[\s\S]*save it/);
    assert.match((await fetchIt("/short")).data.toString(), /Example Domain/, "a short page with no scripts is simply short, not a shell");
    await assert.rejects(fetchIt("/zip"), /application\/zip file cannot be used as context/);
    await assert.rejects(fetchIt("/empty"), /page is empty/);
    await assert.rejects(fetchIt("/denied"), /refused the request \(403\)[\s\S]*Download it/);
    await assert.rejects(fetchIt("/error"), /answered 500/);
    await assert.rejects(fetchIt("/big", { maxBytes: 1000 }), /larger than 1 KB/);
    // A redirect is judged like the link itself: a public page cannot send the server to a login wall or another scheme.
    await assert.rejects(fetchIt("/to-claude"), /cannot open claude\.ai links/);
    await assert.rejects(fetchIt("/to-ftp"), /Only http and https/);
    await assert.rejects(fetchIt("/loop"), /redirects too many times/);
  } finally {
    await s.close();
  }
});

test("a slow site is cut off", async () => {
  const s = await site(() => {
    // Never answers.
  });
  try {
    await assert.rejects(fetchReference(`${s.base}/slow`, { allowPrivate: true, timeoutMs: 300 }), /took too long/);
  } finally {
    await s.close();
  }
});

test("a redirect inside the site is followed to the page", async () => {
  const s = await site((req, res) => {
    if (req.url === "/old") {
      res.writeHead(301, { Location: "/new" });
      return void res.end();
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(article);
  });
  try {
    const page = await fetchReference(`${s.base}/old`, { allowPrivate: true });
    assert.equal(page.url, `${s.base}/new`);
    assert.equal(s.seen.length, 2);
  } finally {
    await s.close();
  }
});

const appIn = (dir: string) => ({ id: "acme", name: "Acme", dir, enabled: true, projects: ["PROJ"] }) as never;

test("the library lists its files by title, finds one only by an exact name, and keeps the index's comments when it adds one", () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, "references"));
  fs.writeFileSync(path.join(dir, "references", "b-spec.html"), "<p>b</p>");
  fs.writeFileSync(path.join(dir, "references", "a-notes.md"), "# a");
  fs.writeFileSync(path.join(dir, "references", ".hidden"), "x");
  fs.writeFileSync(path.join(dir, "references", "references.yaml"), "# my comment\nreferences:\n  b-spec.html:\n    title: Alpha spec\n    description: The spec.\n");
  const app = appIn(dir);
  assert.deepEqual(listReferences(app).map((item) => [item.name, item.title, item.description]), [["a-notes.md", "a-notes.md", ""], ["b-spec.html", "Alpha spec", "The spec."]], "by title; a file with no entry is listed under its file name");
  assert.equal(referenceFile(app, "a-notes.md"), path.join(dir, "references", "a-notes.md"));
  for (const bad of ["../secret.txt", "/etc/passwd", "references.yaml", ".hidden", "nope.md", "a-notes.md/../x"]) assert.equal(referenceFile(app, bad), undefined, bad);

  const saved = saveReference(app, "New Spec.pdf", Buffer.from("%PDF"), { title: "New spec", description: "Added from the console." });
  assert.equal(saved.title, "New spec");
  const index = fs.readFileSync(path.join(dir, "references", "references.yaml"), "utf8");
  assert.match(index, /# my comment/, "the index keeps the comments a person wrote");
  assert.match(index, /title: New spec/);
  assert.match(index, /title: Alpha spec/);
  assert.throws(() => saveReference(app, "New Spec.pdf", Buffer.from("x")), /already has a file/);
  assert.throws(() => saveReference(app, "references.yaml", Buffer.from("x")), /library's own index/);
  assert.throws(() => saveReference(app, "empty.txt", Buffer.alloc(0)), /empty/);
  assert.throws(() => saveReference({ name: "X" } as never, "a.txt", Buffer.from("x")), /no config folder/);
  assert.deepEqual(listReferences({ dir: undefined } as never), []);
  assert.deepEqual(listReferences(appIn(path.join(dir, "elsewhere"))), []);
});

test("one bad line in the index does not take the library away: the files are listed, the problem is said, and the index is not rewritten", () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, "references"));
  fs.writeFileSync(path.join(dir, "references", "spec.md"), "# spec");
  const index = "references:\n  spec.md:\n    description: Layout only: not the figures.\n";
  fs.writeFileSync(path.join(dir, "references", "references.yaml"), index);
  const app = appIn(dir);
  assert.deepEqual(listReferences(app).map((item) => [item.name, item.title]), [["spec.md", "spec.md"]]);
  assert.match(referencesProblem(app)!, /references\.yaml is not valid YAML, so titles and descriptions are not shown/);
  assert.throws(() => saveReference(app, "other.md", Buffer.from("x"), { title: "Other" }), /The file was saved, but .*not valid YAML/);
  assert.ok(fs.existsSync(path.join(dir, "references", "other.md")));
  assert.equal(fs.readFileSync(path.join(dir, "references", "references.yaml"), "utf8"), index, "what a person wrote is left as it was");
  assert.equal(referencesProblem(appIn(temp())), undefined);
});

test("a design system is a design folder with a DESIGN.md, named by its heading, with the entry listed first", () => {
  const dir = temp();
  const app = { dir, name: "Acme" };
  assert.equal(loadDesignSystem(app), undefined, "no folder");
  fs.mkdirSync(path.join(dir, "design"));
  fs.writeFileSync(path.join(dir, "design", "tokens.css"), ":root{}");
  assert.equal(loadDesignSystem(app), undefined, "no DESIGN.md");
  fs.writeFileSync(path.join(dir, "design", "DESIGN.md"), "# Acme design system\nUse the tokens.");
  fs.writeFileSync(path.join(dir, "design", "components.md"), "# c");
  const system = loadDesignSystem(app)!;
  assert.equal(system.name, "Acme design system");
  assert.equal(path.basename(system.files[0].path), "DESIGN.md");
  assert.deepEqual(system.files.map((file) => path.basename(file.path)), ["DESIGN.md", "components.md", "tokens.css"]);
  assert.equal(loadDesignSystem({ name: "NoDir" }), undefined);

  const local = designPromptSection(system, { localWorkspace: true });
  assert.match(local, /DESIGN SYSTEM \(Acme design system\)/);
  assert.match(local, /Read DESIGN\.md first/);
  assert.match(local, /DESIGN\.md \(read this first\)/);
  assert.match(local, /follow the story and say so/);
  assert.doesNotMatch(local, /Use the tokens\./, "a local agent opens the file itself");
  const cloud = designPromptSection(system, { localWorkspace: false });
  assert.match(cloud, /Use the tokens\./, "a cloud agent cannot open it, so the entry file is in the prompt");
  assert.equal(designPromptSection(undefined, { localWorkspace: true }), "");
});

async function routes(dir: string) {
  const attachments = path.join(dir, "attachments");
  const config = { applications: [{ ...(appIn(path.join(dir, "app")) as object), isolation: {}, policy: undefined }], paths: { outputs: { attachments } } } as never;
  const server = http.createServer((req, res) => {
    const helpers = {
      config,
      send: (response: http.ServerResponse, status: number, payload: unknown) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(payload)); },
      readBody: (request: http.IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => { const chunks: Buffer[] = []; request.on("data", (c) => chunks.push(c)); request.on("end", () => resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {})); }),
      failureStatus: (error: unknown) => ((error as { status?: number }).status ?? 400),
      actor: () => "tester@example.com",
    };
    void referenceRoutes(helpers, req, res, new URL(req.url ?? "/", "http://x")).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, json: (await response.json()) as any };
  };
  return { call, attachments, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("a reference is put on a story as an attachment: from the library, from a link, or the other way round into the library", async () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, "app", "references"), { recursive: true });
  fs.mkdirSync(path.join(dir, "app", "design"), { recursive: true });
  fs.writeFileSync(path.join(dir, "app", "design", "DESIGN.md"), "# Acme design\n");
  fs.writeFileSync(path.join(dir, "app", "references", "prototype.html"), `<html><body>${"Prototype text. ".repeat(40)}</body></html>`);
  const r = await routes(dir);
  try {
    const list = await r.call("GET", "/api/references?app=acme");
    assert.equal(list.status, 200);
    assert.equal(list.json.design.name, "Acme design");
    assert.deepEqual(list.json.design.files.map((file: { name: string }) => file.name), ["DESIGN.md"]);
    assert.deepEqual(list.json.references.map((item: { name: string }) => item.name), ["prototype.html"]);
    assert.equal(list.json.canSave, true);

    const attached = await r.call("POST", "/api/references/attach", { app: "acme", name: "prototype.html" });
    assert.equal(attached.status, 201);
    assert.equal(attached.json.name, "prototype.html");
    assert.equal(attached.json.fromLibrary, true);
    assert.match(attached.json.id, /^[a-f0-9]{16}$/);
    assert.ok(fs.existsSync(path.join(r.attachments, attached.json.id, "prototype.html")), "it is an ordinary attachment now");
    assert.equal((await r.call("POST", "/api/references/attach", { app: "acme", name: "../../etc/passwd" })).status, 404);
    assert.equal((await r.call("POST", "/api/references/attach", { app: "nope", name: "prototype.html" })).status, 400);

    // Links: the server never reaches a private address, and a login wall says what to do.
    const local = await r.call("POST", "/api/references/fetch", { url: "http://127.0.0.1:9/x" });
    assert.equal(local.status, 400);
    assert.match(local.json.error, /not a public web address/);
    const claude = await r.call("POST", "/api/references/fetch", { url: "https://claude.ai/artifact/VwVh2PcswQAyoU4w7w63EE?sk=x" });
    assert.equal(claude.status, 422);
    assert.match(claude.json.error, /Download the file/);
    assert.equal((await r.call("POST", "/api/references/fetch", { url: "" })).status, 400);

    // An upload is kept in the library.
    const uploaded = path.join(r.attachments, "0123456789abcdef");
    fs.mkdirSync(uploaded, { recursive: true });
    fs.writeFileSync(path.join(uploaded, "glossary.md"), "# Glossary\nSupplier: a company.");
    const saved = await r.call("POST", "/api/references/save", { app: "acme", attachmentId: "0123456789abcdef", title: "Glossary", description: "Acme terms." });
    assert.equal(saved.status, 201);
    assert.equal(saved.json.title, "Glossary");
    assert.ok(fs.existsSync(path.join(dir, "app", "references", "glossary.md")));
    assert.equal((await r.call("POST", "/api/references/save", { app: "acme", attachmentId: "0123456789abcdef" })).status, 400, "not twice");
    assert.equal((await r.call("POST", "/api/references/save", { app: "acme", attachmentId: "ffffffffffffffff" })).status, 404);
    assert.equal((await r.call("GET", "/api/references?app=acme")).json.references.length, 2);
  } finally {
    await r.close();
  }
});
