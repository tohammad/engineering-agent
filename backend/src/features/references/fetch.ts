import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";

import { htmlToText } from "../../pipeline/core/documents.js";
import { safeFileName } from "../../pipeline/core/run-context.js";

/** A link that could not be turned into a file, with something the person can do about it. */
export class ReferenceFetchError extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
  }
}

export interface FetchedReference {
  name: string;
  data: Buffer;
  type: string;
  url: string;
}

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** For tests only: reach a server on this machine. Never set from a request. */
  allowPrivate?: boolean;
}

/** Hosts whose pages need a person's own login, so a server never sees the content. The message says what to do instead. */
const loginWalled: Array<{ test: RegExp; message: string }> = [
  {
    test: /(^|\.)claude\.ai$/i,
    message:
      "The agent cannot open claude.ai links. An artifact is a page that loads its content in your browser after you sign in, and Claude Design is behind a browser check, so a server sees neither. Download the file (the artifact's Share or Download, or the file from the Design project), then attach it here, or keep it in this application's reference library so every story can use it.",
  },
  { test: /(^|\.)figma\.com$/i, message: "Figma needs your login, so the agent cannot open the link. Export the frames as images or a PDF and attach them." },
  { test: /(^|\.)(notion\.so|notion\.site)$/i, message: "Notion pages need your login, so the agent cannot open the link. Export the page as Markdown or PDF and attach it." },
  { test: /(^|\.)(atlassian\.net|atlassian\.com)$/i, message: "Jira and Confluence need your login. Attach the file to the Jira story, which the agent reads, or export the page and attach it here." },
  { test: /(^|\.)(docs|drive|sheets|slides)\.google\.com$/i, message: "Google Docs and Drive need your login. Download the document (File, Download) and attach it here." },
  { test: /(^|\.)(sharepoint\.com|onedrive\.live\.com|1drv\.ms)$/i, message: "SharePoint and OneDrive need your login. Download the file and attach it here." },
];

/** Addresses that are not on the public internet. A link to one is a way into the network, not a document. */
const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) privateRanges.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32], ["64:ff9b::", 96], ["100::", 64]] as const) privateRanges.addSubnet(address, prefix, "ipv6");

/** True for an address that is on the public internet. An IPv4 address inside an IPv6 one is judged as the IPv4 address. */
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = net.isIP(ip);
  if (family === 0) return false;
  return !privateRanges.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** A DNS lookup that refuses to resolve to a private address, so what is checked is exactly what is connected to. */
function guardedLookup(allowPrivate: boolean): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...(options as dns.LookupOptions), all: true }, (error, addresses) => {
      if (error) return (callback as (error: Error | null, ...rest: unknown[]) => void)(error);
      const list = (addresses as dns.LookupAddress[]) ?? [];
      const bad = list.find((item) => !allowPrivate && !isPublicAddress(item.address));
      if (bad || list.length === 0) return (callback as (error: Error | null, ...rest: unknown[]) => void)(new ReferenceFetchError(`${hostname} is not a public web address, so the agent will not fetch it.`, 400));
      if ((options as dns.LookupOptions).all) return (callback as (error: null, addresses: dns.LookupAddress[]) => void)(null, list);
      (callback as (error: null, address: string, family: number) => void)(null, list[0].address, list[0].family);
    });
  };
}

const textTypes = /^(text\/(html|plain|markdown|csv|xml|x-markdown)|application\/(json|xhtml\+xml|xml))\b/i;
const documentTypes = /^application\/(pdf|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))\b/i;
const imageTypes = /^image\/(png|jpeg|gif|webp|svg\+xml)\b/i;

const extensionFor = (type: string) =>
  /html|xhtml/.test(type) ? ".html" : /markdown/.test(type) ? ".md" : /json/.test(type) ? ".json" : /csv/.test(type) ? ".csv" : /xml/.test(type) && !/officedocument/.test(type) ? ".xml"
  : /pdf/.test(type) ? ".pdf" : /wordprocessingml/.test(type) ? ".docx" : /spreadsheetml/.test(type) ? ".xlsx" : /presentationml/.test(type) ? ".pptx"
  : /png/.test(type) ? ".png" : /jpeg/.test(type) ? ".jpg" : /gif/.test(type) ? ".gif" : /webp/.test(type) ? ".webp" : /svg/.test(type) ? ".svg" : /^text\//.test(type) ? ".txt" : "";

/** The address to fetch, or an error saying why not. Called for the link and again for every redirect. */
export function checkReferenceUrl(raw: string, options: Pick<FetchOptions, "allowPrivate"> = {}): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ReferenceFetchError(`"${raw.trim().slice(0, 80)}" is not a web address. Paste the whole link, starting with https://.`, 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ReferenceFetchError("Only http and https links can be fetched.", 400);
  if (url.username || url.password) throw new ReferenceFetchError("A link with a user name or password in it is not fetched. Download the file and attach it.", 400);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  for (const wall of loginWalled) if (wall.test.test(host)) throw new ReferenceFetchError(wall.message);
  if (!options.allowPrivate) {
    // The host first, so a private address is called what it is whatever port it names.
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new ReferenceFetchError(`${host} is not a public web address, so the agent will not fetch it.`, 400);
    if (net.isIP(host) && !isPublicAddress(host)) throw new ReferenceFetchError(`${host} is not a public web address, so the agent will not fetch it.`, 400);
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (port !== 80 && port !== 443) throw new ReferenceFetchError("Only the ordinary web ports (80 and 443) are fetched.", 400);
  }
  return url;
}

function request(url: URL, options: Required<Pick<FetchOptions, "timeoutMs" | "maxBytes">> & Pick<FetchOptions, "allowPrivate">): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    // Settles once. The connection is closed afterwards without passing it an error, which Node would raise on its own.
    const finish = (outcome: () => void, req?: http.ClientRequest) => {
      if (settled) return;
      settled = true;
      outcome();
      req?.destroy();
    };
    const send = url.protocol === "https:" ? https.request : http.request;
    // No cookies, no credentials, no referrer: the request carries nothing of the person's.
    const req = send(url, { method: "GET", lookup: guardedLookup(Boolean(options.allowPrivate)), timeout: options.timeoutMs, headers: { "User-Agent": "engineering-agent-reference-fetch/1", Accept: "text/html,text/markdown,text/plain,application/pdf,application/json;q=0.9,*/*;q=0.1", "Accept-Encoding": "identity" } }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.maxBytes) {
          const limit = options.maxBytes < 1024 * 1024 ? `${Math.round(options.maxBytes / 1024)} KB` : `${Math.round(options.maxBytes / 1024 / 1024)} MB`;
          finish(() => reject(new ReferenceFetchError(`The page is larger than ${limit}.`, 413)), req);
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => finish(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) })));
      res.on("error", (error) => finish(() => reject(new ReferenceFetchError(`The connection to ${url.hostname} broke: ${error.message}`, 502))));
    });
    req.on("timeout", () => finish(() => reject(new ReferenceFetchError("The site took too long to answer.", 504)), req));
    req.on("error", (error) => finish(() => reject(error instanceof ReferenceFetchError ? error : new ReferenceFetchError(`Could not reach ${url.hostname}: ${error.message}`, 502))));
    req.end();
  });
}

/**
 * Fetches a public web page or file so it can be given to the agent as context. It refuses anything that is not on the
 * public internet (checked on every address it connects to, and on every redirect), anything that needs a login, anything
 * large or slow, and a page that only shows its content after running scripts, since the agent would read nothing.
 */
export async function fetchReference(raw: string, options: FetchOptions = {}): Promise<FetchedReference> {
  const settings = { timeoutMs: options.timeoutMs ?? 20_000, maxBytes: options.maxBytes ?? 8 * 1024 * 1024, allowPrivate: options.allowPrivate };
  let url = checkReferenceUrl(raw, options);
  const started = Date.now();
  for (let hop = 0; ; hop += 1) {
    const left = settings.timeoutMs - (Date.now() - started);
    if (left <= 0) throw new ReferenceFetchError("The site took too long to answer.", 504);
    const result = await request(url, { ...settings, timeoutMs: left });
    if ([301, 302, 303, 307, 308].includes(result.status)) {
      const location = String(result.headers.location ?? "");
      if (!location) throw new ReferenceFetchError("The site redirected without saying where.", 502);
      if (hop >= (options.maxRedirects ?? 3)) throw new ReferenceFetchError("The link redirects too many times.", 502);
      // Each hop is checked like the first: a public page cannot send the server to a private one, or to a login wall.
      url = checkReferenceUrl(new URL(location, url).toString(), options);
      continue;
    }
    if (result.status === 401 || result.status === 403) throw new ReferenceFetchError(`${url.hostname} refused the request (${result.status}). The page needs a login or blocks servers. Download it and attach the file.`);
    if (result.status === 404 || result.status === 410) throw new ReferenceFetchError(`${url.hostname} has no page at that address (${result.status}).`);
    if (result.status !== 200) throw new ReferenceFetchError(`${url.hostname} answered ${result.status}.`, 502);
    if (result.body.length === 0) throw new ReferenceFetchError("The page is empty.");
    const type = String(result.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() || "text/html";
    if (!textTypes.test(type) && !documentTypes.test(type) && !imageTypes.test(type)) throw new ReferenceFetchError(`A ${type} file cannot be used as context. Links to web pages, Markdown, text, PDF, Word, Excel, PowerPoint and images work.`);
    if (/html/.test(type)) {
      // A page that builds itself in the browser gives a server a shell with no content. Better to say so than to attach nothing.
      const html = result.body.toString("utf8");
      const text = htmlToText(html);
      // Only when it also loads scripts: a short page that is simply short is a fine reference.
      if (text.replace(/\s+/g, " ").trim().length < 200 && /<script\b/i.test(html)) throw new ReferenceFetchError("This page builds its content with JavaScript after it loads, so a server sees almost nothing of it. Open it in your browser and save it (Save as, or print to PDF), then attach that file.");
    }
    const disposition = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(String(result.headers["content-disposition"] ?? ""))?.[1];
    const last = decodeURIComponent(path.posix.basename(url.pathname) || "");
    const base = safeFileName(disposition ? decodeURIComponent(disposition) : last || url.hostname);
    const extension = extensionFor(type);
    const named = path.extname(base) ? base : `${base}${extension}`;
    return { name: safeFileName(named), data: result.body, type, url: url.toString() };
  }
}
