// Signs in to a live page with the account it is given and looks at the page at several sizes and themes. Run by the engineering agent as
//   node checker.mjs <config.json>
// with UI_VERIFY_EMAIL and UI_VERIFY_PASSWORD in the environment (never in the config or the arguments, so they are not written to disk or
// shown in a process list). It writes <outDir>/result.json and one picture per size and theme, and prints one line of progress per step.
// Playwright is loaded from the folder the config names (an application that already runs Playwright tests has it), so this adds no dependency.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { baseUrl, pagePath, login, viewports, themes, rewrites, outDir, playwrightDir, sessionFile, settleMs = 2500 } = config;
const email = process.env.UI_VERIFY_EMAIL ?? "";
const password = process.env.UI_VERIFY_PASSWORD ?? "";
const totpSecret = process.env.UI_VERIFY_TOTP_SECRET ?? "";
const say = (line) => console.log([password, email, totpSecret].filter(Boolean).reduce((text, secret) => text.split(secret).join("***"), line));

const require = createRequire(path.join(playwrightDir, "package.json"));
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  try {
    ({ chromium } = require("@playwright/test"));
  } catch {
    console.log(`FATAL: Playwright is not installed in ${playwrightDir}. Install it there, or point ui_verify.playwright.path in policy.yaml at a folder that has it.`);
    process.exit(3);
  }
}

// Runs in the page. Returns what is wrong with what is on screen, each with a short selector so a person (and the agent) can find it.
function audit({ narrow }) {
  const found = [];
  const hint = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      const name = node.tagName.toLowerCase();
      const cls = [...node.classList].filter((item) => !/^(css|sc|jsx)-|\d{3,}/.test(item)).slice(0, 2).join(".");
      parts.unshift(cls ? `${name}.${cls}` : name);
      if (node.id) {
        parts[0] = `${name}#${node.id}`;
        break;
      }
    }
    return parts.join(" > ");
  };
  const visible = (el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0.05 && box.width > 1 && box.height > 1;
  };
  // Content a scrolling or clipping container is meant to hide (a row of tabs, a carousel) is not "sticking out".
  const clipped = (el) => {
    const box = el.getBoundingClientRect();
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== "visible" || style.overflow !== "visible") {
        const outer = node.getBoundingClientRect();
        if (box.right > outer.right + 1 || box.left < outer.left - 1) return true;
      }
    }
    return false;
  };
  const flagged = new Set();
  const add = (rule, severity, el, message) => found.push({ rule, severity, selector: hint(el), message, text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 60) });
  const root = document.documentElement;
  if (root.scrollWidth > window.innerWidth + 1) add("page-scrolls-sideways", "error", document.body, `The page is ${root.scrollWidth}px wide in a ${window.innerWidth}px window.`);
  const luminance = ([r, g, b]) => [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const parse = (value) => {
    const m = /rgba?\(([^)]+)\)/.exec(value);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
  };
  const backgroundOf = (el) => {
    for (let node = el; node; node = node.parentElement) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0.95) return [c.r, c.g, c.b];
    }
    return [255, 255, 255];
  };
  let contrastFound = 0;
  const all = [...document.querySelectorAll("body *")].slice(0, 6000);
  for (const el of all) {
    if (!visible(el)) continue;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").trim();
    if (/(^|\s)(undefined|NaN|null|\[object Object\])(\s|$)/.test(own)) add("raw-value-on-screen", "error", el, `Shows "${own.slice(0, 40)}".`);
    if (box.right > window.innerWidth + 2 && box.left < window.innerWidth && ownText && style.position !== "fixed" && !clipped(el) && ![...flagged].some((parent) => parent.contains(el))) {
      flagged.add(el);
      add("sticks-out-of-window", "error", el, `Extends ${Math.round(box.right - window.innerWidth)}px past the right edge.`);
    }
    if (ownText && (style.overflow === "hidden" || style.overflowX === "hidden") && style.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) add("text-cut-off", "error", el, `Text is ${el.scrollWidth}px wide in a ${el.clientWidth}px box and the rest is hidden.`);
    if (ownText && contrastFound < 12) {
      const fg = parse(style.color);
      if (fg && fg.a > 0.5) {
        const bg = backgroundOf(el);
        const l1 = luminance([fg.r, fg.g, fg.b]);
        const l2 = luminance(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5) && !el.closest("[disabled],[aria-disabled=true]")) {
          contrastFound += 1;
          add("low-contrast", ratio < 3 ? "error" : "warning", el, `Contrast ${ratio.toFixed(1)}:1 (needs ${large ? 3 : 4.5}:1).`);
        }
      }
    }
    if (el.matches("button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=tab]")) {
      if (narrow && (box.width < 24 || box.height < 24)) add("small-touch-target", "warning", el, `Only ${Math.round(box.width)}x${Math.round(box.height)}px to tap.`);
      const named = (el.innerText || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || el.value || "").trim() || el.labels?.length || el.getAttribute("aria-labelledby");
      if (!named) add("no-accessible-name", "warning", el, "A control a person cannot tell from a screen reader.");
    }
    if (el.tagName === "IMG") {
      if (!el.complete || el.naturalWidth === 0) add("broken-image", "error", el, "The picture did not load.");
      else if (!el.hasAttribute("alt")) add("image-without-alt", "warning", el, "No alt text.");
    }
  }
  // Two boxes of text drawn on top of each other: the common look of a layout that has broken at a size.
  const texts = all.filter((el) => visible(el) && el.children.length === 0 && (el.textContent || "").trim().length > 1 && !clipped(el) && el.getBoundingClientRect().left < window.innerWidth).slice(0, 400);
  let overlaps = 0;
  for (let i = 0; i < texts.length && overlaps < 10; i += 1) {
    const a = texts[i].getBoundingClientRect();
    for (let j = i + 1; j < texts.length && j < i + 25; j += 1) {
      if (texts[i].contains(texts[j]) || texts[j].contains(texts[i])) continue;
      const b = texts[j].getBoundingClientRect();
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 6 && h > 6 && w * h > 0.4 * Math.min(a.width * a.height, b.width * b.height)) {
        overlaps += 1;
        add("text-overlaps-text", "error", texts[i], `Overlaps "${(texts[j].textContent || "").trim().slice(0, 30)}" (${texts[j].tagName.toLowerCase()}).`);
        break;
      }
    }
  }
  return found;
}

// The code an authenticator app would show (RFC 6238: 30-second steps, 6 digits, HMAC-SHA1), from the secret the account was enrolled with.
function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/[\s=-]/g, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, "0");
}

// A code someone types into the console while the run waits: it appears as <outDir>/otp.txt, is read once and removed.
async function waitForTypedCode(seconds) {
  const file = path.join(outDir, "otp.txt");
  say("NEED_OTP");
  for (let waited = 0; waited < seconds; waited += 1) {
    if (fs.existsSync(file)) {
      const code = fs.readFileSync(file, "utf8").trim();
      fs.rmSync(file, { force: true });
      if (code) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return "";
}

const browser = await chromium.launch({ headless: true });
const result = { baseUrl, pagePath, startedAt: new Date().toISOString(), signedIn: false, sizes: [], fatal: "" };
fs.mkdirSync(outDir, { recursive: true });
const ignored = /google-analytics|googletagmanager|favicon/;
try {
  // One window for the whole check: it signs in once and is resized for each size, so the session (which may live in session storage) is kept.
  // A session from an earlier look of this run, so a later look does not sign in (and ask for a one-time code) again.
  let saved = null;
  try {
    saved = sessionFile && fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, "utf8")) : null;
  } catch {
    saved = null;
  }
  const context = await browser.newContext({ viewport: { width: viewports[0].width, height: viewports[0].height }, ignoreHTTPSErrors: true, ...(saved ? { storageState: saved.state } : {}) });
  // Some apps keep the session in session storage, which a saved state does not hold.
  if (saved?.session) await context.addInitScript(({ origin, items }) => { if (location.origin === origin) for (const [key, value] of Object.entries(items)) sessionStorage.setItem(key, value); }, { origin: saved.origin, items: saved.session });
  for (const rewrite of rewrites) {
    await context.route(rewrite.from.includes("*") ? rewrite.from : `${rewrite.from}**`, async (route) => {
      const target = rewrite.to.replace(/\*$/, "") + new URL(route.request().url()).pathname.slice(new URL(rewrite.from.replace(/\*+$/, "")).pathname.length);
      try {
        await route.continue({ url: target });
      } catch {
        await route.abort();
      }
    });
  }
  const page = await context.newPage();
  let consoleErrors = [];
  let failed = [];
  // "Failed to load resource" is the browser's own line for a request that failed, which is reported with its address below. A React "Warning:" is
  // a matter for the developers, not a broken page, so it is a warning.
  page.on("console", (message) => {
    const line = message.text();
    if (message.type() !== "error" || ignored.test(line) || /^Failed to load resource/.test(line)) return;
    consoleErrors.push(line.slice(0, 300));
  });
  page.on("pageerror", (error) => consoleErrors.push(`Uncaught: ${String(error.message).slice(0, 300)}`));
  page.on("response", (response) => {
    const status = response.status();
    const url = response.url();
    if (status >= 400 && !ignored.test(url)) failed.push({ status, url: url.replace(/\?.*$/, "").slice(0, 200) });
  });
  const waitSignedIn = () => (login.success.startsWith("url:") ? page.waitForURL(login.success.slice(4), { timeout: login.timeoutSeconds * 1000 }) : page.waitForSelector(login.success, { timeout: login.timeoutSeconds * 1000 }));
  const signedInAlready = async () => {
    await page.goto(baseUrl + pagePath, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2500);
    return !page.url().includes(login.path) && (await page.evaluate(() => (document.body.innerText || "").trim().length).catch(() => 0)) > 40;
  };
  if (saved && (await signedInAlready())) {
    result.signedIn = true;
    say("Using the session from the earlier look.");
  } else {
    await page.goto(baseUrl + login.path, { waitUntil: "domcontentloaded", timeout: 60000 });
    try {
      await page.fill(login.email, email, { timeout: login.timeoutSeconds * 1000 });
      // Some sign-in pages ask for the email first and show the password after a button.
      if (login.next) {
        await page.click(login.next);
        await page.waitForSelector(login.password, { timeout: login.timeoutSeconds * 1000 });
      }
      await page.fill(login.password, password);
      await page.click(login.submit);
      // Signed in, or asked for a one-time code (multi-factor): whichever comes first.
      if (login.otp) {
        const first = await Promise.race([waitSignedIn().then(() => "in"), page.waitForSelector(login.otp.field, { timeout: login.timeoutSeconds * 1000 }).then(() => "otp")]);
        if (first === "otp") {
          const code = totpSecret ? totp(totpSecret) : await waitForTypedCode(login.otp.timeoutSeconds);
          if (!code) throw new Error("No one-time code was given in time.");
          await page.fill(login.otp.field, code);
          if (login.otp.submit) await page.click(login.otp.submit);
          else await page.keyboard.press("Enter");
          await waitSignedIn();
        }
      } else await waitSignedIn();
      result.signedIn = true;
      if (sessionFile) {
        const session = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage))).catch(() => ({}));
        fs.writeFileSync(sessionFile, JSON.stringify({ state: await context.storageState(), session, origin: new URL(page.url()).origin }));
      }
    } catch (error) {
      // A refused sign-in is never tried again: shared accounts lock after a few failed attempts.
      result.fatal = `Could not sign in at ${baseUrl + login.path}: ${String(error.message).split("\n")[0]}`;
      await page.screenshot({ path: path.join(outDir, "sign-in-failed.png") }).catch(() => {});
    }
  }
  if (result.signedIn) {
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      consoleErrors = [];
      failed = [];
      await page.goto(baseUrl + pagePath, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
      // Until the page has stopped changing: a spinner that is still turning is not a page to judge.
      let lastLength = -1;
      for (let waited = 0, steady = 0; waited < 25000 && steady < 3; waited += 1000) {
        await page.waitForTimeout(1000);
        const length = await page.evaluate(() => (document.body.innerText || "").length + document.querySelectorAll("[class*=loading],[class*=spinner],[class*=skeleton]").length * 1000).catch(() => 0);
        steady = length === lastLength ? steady + 1 : 0;
        lastLength = length;
      }
      for (const theme of themes) {
        if (theme.script) {
          await page.evaluate(theme.script).catch(() => {});
          await page.waitForTimeout(800);
        }
        const file = `${viewport.name}-${theme.name}.png`;
        await page.screenshot({ path: path.join(outDir, file), fullPage: true }).catch(() => {});
        // A long page shrinks to nothing when it is looked at as one picture, so it is also cut into pieces (-1, -2, ...) that can be read.
        const total = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
        const step = Math.round(viewport.height * 1.5);
        for (let piece = 0; piece * step < total && piece < 8; piece += 1) {
          await page.screenshot({ path: path.join(outDir, `${viewport.name}-${theme.name}-${piece + 1}.png`), fullPage: true, clip: { x: 0, y: piece * step, width: viewport.width, height: Math.min(step, total - piece * step) } }).catch(() => {});
        }
        const findings = await page.evaluate(audit, { narrow: viewport.width <= 768 }).catch((error) => [{ rule: "check-failed", severity: "warning", selector: "", message: String(error.message).slice(0, 200), text: "" }]);
        // A page with almost nothing on it is the worst result, and the one a list of "nothing is cut off" would call fine.
        const shown = await page.evaluate(() => (document.body.innerText || "").trim().length).catch(() => 0);
        if (shown < 40) findings.unshift({ rule: "blank-page", severity: "error", selector: "body", message: `Only ${shown} characters are on the page. It did not load, or it was sent somewhere else (${page.url().slice(0, 120)}).`, text: "" });
        for (const entry of consoleErrors.slice(0, 8)) findings.push({ rule: /^Warning:/.test(entry) ? "react-warning" : "console-error", severity: /^Warning:/.test(entry) ? "warning" : "error", selector: "", message: entry, text: "" });
        for (const entry of failed.slice(0, 8)) findings.push({ rule: "request-failed", severity: entry.status >= 500 ? "error" : "warning", selector: "", message: `${entry.status} ${entry.url}`, text: "" });
        result.sizes.push({ viewport: viewport.name, width: viewport.width, theme: theme.name, picture: file, findings });
        say(`${viewport.name} ${theme.name}: ${findings.filter((f) => f.severity === "error").length} errors, ${findings.filter((f) => f.severity !== "error").length} warnings.`);
      }
    }
  }
} catch (error) {
  result.fatal = result.fatal || String(error.message).split("\n")[0];
} finally {
  await browser.close();
  fs.writeFileSync(path.join(outDir, "result.json"), JSON.stringify(result, null, 1));
}
