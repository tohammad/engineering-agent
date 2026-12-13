import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { Application } from "../../types.js";
import { parseTokens, type Token } from "../ui-audit/tokens.js";

/** What the console may serve from a design system folder. Anything else (scripts for tooling, archives, the Windows zone markers) is not served. */
const served: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

/** The folder of an application's design system: the one the ui_audit policy names, else the design folder itself, else its only subfolder that holds one. */
export function designRoot(app: Pick<Application, "dir" | "policy">): string | undefined {
  if (!app.dir) return undefined;
  const design = path.join(app.dir, "design");
  if (!fs.existsSync(design)) return undefined;
  const holds = (folder: string) => ["README.md", "DESIGN.md", "colors_and_type.css", "tokens.css"].some((name) => fs.existsSync(path.join(folder, name)));
  const named = app.policy?.uiAudit?.designFolder;
  if (named) {
    const folder = path.resolve(design, named);
    return folder.startsWith(design + path.sep) && holds(folder) ? folder : undefined;
  }
  const subfolders = fs.readdirSync(design, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(design, entry.name));
  // A newer export in a subfolder is the design system; the files beside it are the older notes the agent also reads.
  return subfolders.find((folder) => fs.existsSync(path.join(folder, "colors_and_type.css"))) ?? (holds(design) ? design : undefined);
}

export interface DesignOverview {
  name: string;
  /** The README of the design system. */
  readme: string;
  tokens: Array<Pick<Token, "name" | "value" | "group" | "hex" | "px">>;
  components: Array<{ name: string; page?: string }>;
  cards: Array<{ name: string; group: string; subtitle: string; viewport: string; path: string }>;
  handoff: Array<{ name: string; path: string }>;
  recipes: Array<{ name: string; path: string }>;
  /** The widget library: the overview page first, then each widget on its own page. */
  widgets: Array<{ name: string; path: string }>;
  /** What the adherence lint checks, in words. */
  rules: string[];
  screenshots: number;
}

const readable = (name: string) => !name.includes("Zone.Identifier") && !name.startsWith(".");

/** What the Design system screen shows: the README, the tokens, the components, the specimen cards, the screen specs and the recipes. */
export function designOverview(root: string): DesignOverview {
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(root, name), "utf8");
    } catch {
      return "";
    }
  };
  const readme = read("README.md") || read("DESIGN.md");
  const css = read("colors_and_type.css") || read("tokens.css");
  let manifest: { components?: Array<{ name: string; sourcePath?: string }>; cards?: Array<{ path: string; group?: string; viewport?: string; subtitle?: string; name: string }> } = {};
  try {
    manifest = JSON.parse(read("_ds_manifest.json") || "{}");
  } catch {
    manifest = {};
  }
  const list = (folder: string, test: RegExp) => {
    try {
      return fs.readdirSync(path.join(root, folder)).filter((name) => readable(name) && test.test(name)).sort();
    } catch {
      return [];
    }
  };
  // A component's specimen page is the html file beside its source (components/Button/button.html).
  const components = (manifest.components ?? [])
    .filter((component) => /^[A-Z][A-Za-z]+$/.test(component.name))
    .map((component) => {
      const folder = component.sourcePath ? path.dirname(component.sourcePath) : "";
      const page = folder ? list(folder, /\.html$/i)[0] : undefined;
      return { name: component.name, ...(page ? { page: `${folder}/${page}` } : {}) };
    });
  let rules: string[] = [];
  try {
    const lint = JSON.parse(read("_adherence.oxlintrc.json") || "{}");
    const restricted = lint.rules?.["no-restricted-syntax"]?.[1] ? (lint.rules["no-restricted-syntax"] as unknown[]).slice(1) : [];
    rules = (restricted as Array<{ message?: string }>).map((item) => item.message ?? "").filter((message) => message && !/doesn't accept that prop|must be one of/.test(message));
  } catch {
    rules = [];
  }
  const name = /^#\s+(.+)$/m.exec(readme)?.[1]?.trim() ?? path.basename(root);
  return {
    name,
    readme: readme.slice(0, 60_000),
    tokens: parseTokens(css).map(({ name: tokenName, value, group, hex, px }) => ({ name: tokenName, value, group, ...(hex ? { hex } : {}), ...(px !== undefined ? { px } : {}) })),
    components,
    cards: (manifest.cards ?? []).filter((card) => card.path && readable(path.basename(card.path))).map((card) => ({ name: card.name, group: card.group ?? "", subtitle: card.subtitle ?? "", viewport: card.viewport ?? "700x300", path: card.path })),
    handoff: list("handoff", /\.html$/i).map((file) => ({ name: file.replace(/\.html$/i, ""), path: `handoff/${file}` })),
    recipes: list("", /Claude Code prompt\.md$/i).map((file) => ({ name: file.replace(/ - Claude Code prompt\.md$/i, ""), path: file })),
    widgets: [
      ...list("widget-library", /^Widget Library\.html$/i).map((file) => ({ name: "All widgets", path: `widget-library/${file}` })),
      ...list("widget-library", /\.dc\.html$/i).map((file) => ({ name: file.replace(/\.dc\.html$/i, ""), path: `widget-library/${file}` })),
    ],
    rules,
    screenshots: list("screenshots", /\.png$/i).length,
  };
}

/** A file of the design system, only if it is inside the folder and of a kind that is served. */
export function designFile(root: string, relative: string): { file: string; type: string } | null {
  let decoded = relative;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.split("/").some((part) => part === ".." || !readable(part))) return null;
  const file = path.resolve(root, decoded);
  if (!file.startsWith(path.resolve(root) + path.sep)) return null;
  const type = served[path.extname(file).toLowerCase()];
  if (!type || !fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return { file, type };
}

/**
 * Pages of the design system are shown in frames, which cannot send the console's sign-in header. So the page asks for a link that holds a short-lived
 * token in its path (the pages' own relative links then keep it), signed with a key kept only on this machine. A token opens one application's design files, for an hour.
 */
export class DesignLinks {
  private readonly key: Buffer;

  constructor(stateDir: string) {
    const file = path.join(stateDir, "design-system.key");
    fs.mkdirSync(stateDir, { recursive: true });
    try {
      this.key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex");
      if (this.key.length < 16) throw new Error("short");
    } catch {
      this.key = crypto.randomBytes(32);
      fs.writeFileSync(file, this.key.toString("hex"), { mode: 0o600 });
    }
  }

  issue(applicationId: string, now = Date.now()) {
    const expires = Math.floor(now / 1000) + 3600;
    const body = `${applicationId}.${expires}`;
    return `${body}.${crypto.createHmac("sha256", this.key).update(body).digest("hex").slice(0, 32)}`;
  }

  /** The application the token is for, or null when it is wrong or has expired. */
  verify(token: string, now = Date.now()): string | null {
    const match = /^([a-z0-9][a-z0-9-]*)\.(\d+)\.([0-9a-f]{32})$/.exec(token);
    if (!match) return null;
    const expected = crypto.createHmac("sha256", this.key).update(`${match[1]}.${match[2]}`).digest("hex").slice(0, 32);
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(match[3]))) return null;
    return Number(match[2]) * 1000 >= now ? match[1] : null;
  }
}

/**
 * A page of the design system runs in a sandbox that cannot reach this console. That also means it has no localStorage (reading it throws), and
 * the pages use it to remember the theme, so their script stops before it draws anything. This adds a small in-memory storage in front of the page's
 * own scripts, only when the real one is not available. Nothing leaves the page.
 */
export const storageShim = '<script>(function(){function m(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}try{window.localStorage.getItem("x")}catch(e){["localStorage","sessionStorage"].forEach(function(n){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}})}})()</script>';

export function withStorageShim(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (tag) => tag + storageShim) : storageShim + html;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/**
 * The page a design file opens in a tab of its own: a bar with Screenshot and Full screen over the file in a sandboxed frame. The raw file has no
 * controls and, being sandboxed, cannot capture itself; this page is the console's own origin, so it can ask the browser to share the tab and
 * cut the frame out of it. `src` is the file's own link (a relative path under the same signed token).
 */
export function viewerPage(title: string, src: string): string {
  const name = escapeHtml(title);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title>
<style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column;font:13px system-ui,sans-serif;background:#f4f4f4;color:#161616}
header{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#fff;border-bottom:1px solid #e0e0e0}h1{flex:1;margin:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button{font:inherit;padding:5px 10px;border:1px solid #c6c6c6;border-radius:6px;background:#fff;cursor:pointer}button.primary{background:#0049c0;border-color:#0049c0;color:#fff}button:disabled{opacity:.6}
main{flex:1;min-height:0;display:flex}iframe{flex:1;border:0;background:#fff}#note{color:#da1e28;font-size:12px}body.full header{display:none}</style></head>
<body><header><h1>${name}</h1><span id="note" role="alert"></span><button id="shot" title="Save a picture of this as a PNG. Your browser asks to share this tab once; choose it.">Screenshot</button><button id="full" class="primary">Full screen</button></header>
<main id="stage"><iframe id="frame" title="${name}" sandbox="allow-scripts allow-popups" src="${escapeHtml(src)}"></iframe></main>
<script>
(function(){
var frame=document.getElementById("frame"),note=document.getElementById("note"),shot=document.getElementById("shot"),full=document.getElementById("full"),stage=document.getElementById("stage");
if(!(navigator.mediaDevices&&navigator.mediaDevices.getDisplayMedia))shot.style.display="none";
full.onclick=function(){if(document.fullscreenElement)document.exitFullscreen();else stage.requestFullscreen&&stage.requestFullscreen()};
document.addEventListener("fullscreenchange",function(){full.textContent=document.fullscreenElement?"Exit full screen":"Full screen"});
shot.onclick=async function(){
  note.textContent="";shot.disabled=true;var stream;
  try{
    stream=await navigator.mediaDevices.getDisplayMedia({video:{displaySurface:"browser"},audio:false,preferCurrentTab:true,selfBrowserSurface:"include"});
    var track=stream.getVideoTracks()[0],cropped=false;
    if(window.CropTarget&&track.cropTo){try{await track.cropTo(await CropTarget.fromElement(frame));cropped=true}catch(e){}}
    var video=document.createElement("video");video.muted=true;video.srcObject=stream;await video.play();
    await new Promise(function(r){setTimeout(r,350)});
    var canvas=document.createElement("canvas");canvas.width=video.videoWidth;canvas.height=video.videoHeight;canvas.getContext("2d").drawImage(video,0,0);
    var blob=await new Promise(function(r){canvas.toBlob(r,"image/png")});
    var link=document.createElement("a");link.href=URL.createObjectURL(blob);link.download=${JSON.stringify(title.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "design")}+(cropped?"":"-page")+".png";link.click();
  }catch(e){if(!(e&&e.name==="NotAllowedError"))note.textContent=(e&&e.message)||"The picture could not be made."}
  finally{if(stream)stream.getTracks().forEach(function(t){t.stop()});shot.disabled=false}
};
})();
</script></body></html>`;
}
