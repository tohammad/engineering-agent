import { useEffect, useMemo, useRef, useState } from "react";

import { DesignOverview, DesignToken, loadDesign, loadDesignText } from "../../api";
import { cx } from "../../shared/lib";
import { Markdown } from "../../shared/ui/Markdown";
import { PaletteIcon, Spinner } from "../../shared/ui/Icons";
import { ScreenshotButton } from "../../shared/ui/ScreenshotButton";

type Tab = "overview" | "tokens" | "components" | "specimens" | "screens" | "widgets" | "recipes" | "rules";
const tabs: Array<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "tokens", label: "Tokens" },
  { id: "components", label: "Components" },
  { id: "specimens", label: "Specimens" },
  { id: "screens", label: "Screen specs" },
  { id: "widgets", label: "Widgets" },
  { id: "recipes", label: "Fix recipes" },
  { id: "rules", label: "Rules checked" },
];

/** A page of the design system in a frame. It is sandboxed: it can run its own scripts but cannot reach this console or its sign-in. */
function Frame({ src, title, height, className }: { src: string; title: string; height: number | string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="relative">
      <iframe title={title} src={src} sandbox="allow-scripts allow-popups" loading="lazy" className={cx("w-full rounded-lg border border-line bg-white", className)} style={{ height }} />
      <div className="absolute end-3 top-3 opacity-70 transition hover:opacity-100 focus-within:opacity-100"><ScreenshotButton target={box} name={title} /></div>
    </div>
  );
}

/** The widget library: search the list, view one widget in the page, in full screen, or in a tab of its own. */
function Widgets({ widgets, baseUrl, selected, onSelect }: { widgets: Array<{ name: string; path: string }>; baseUrl: string; selected: string; onSelect: (path: string) => void }) {
  const [query, setQuery] = useState("");
  const [full, setFull] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const q = query.trim().toLowerCase();
  const shown = widgets.filter((item) => !q || item.name.toLowerCase().includes(q));
  const current = widgets.find((item) => item.path === selected) ?? widgets[0];
  const src = `${baseUrl}${current.path.split("/").map(encodeURIComponent).join("/")}`;
  const step = (by: number) => {
    const at = widgets.indexOf(current);
    onSelect(widgets[(at + by + widgets.length) % widgets.length].path);
  };
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.current?.requestFullscreen?.().catch(() => undefined);
  };
  return (
    <div className="grid gap-4 lg:grid-cols-[15rem_1fr]">
      <div className="space-y-2">
        <input className="input w-full" placeholder={`Search ${widgets.length - 1} widgets…`} value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search widgets" />
        <ul className="max-h-[70vh] space-y-1 overflow-y-auto">
          {shown.map((item) => <li key={item.path}><button type="button" onClick={() => onSelect(item.path)} className={cx("w-full rounded-lg px-3 py-1.5 text-left text-xs", current.path === item.path ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>{item.name}</button></li>)}
          {shown.length === 0 ? <li className="px-3 py-2 text-xs text-muted">No widget matches.</li> : null}
        </ul>
      </div>
      <div ref={stage} className={cx("flex min-w-0 flex-col gap-2", full && "bg-surface p-3")}>
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{current.name}</p>
          <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => step(-1)} aria-label="Previous widget">←</button>
          <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => step(1)} aria-label="Next widget">→</button>
          <a className="btn btn-secondary px-2.5 py-1 text-xs" href={`${src}?view=1`} target="_blank" rel="noreferrer">Open in new tab</a>
          <button type="button" className="btn btn-primary px-2.5 py-1 text-xs" onClick={toggleFull}>{full ? "Exit full screen" : "Full screen"}</button>
        </div>
        <Frame src={src} title={current.name} height={full ? "calc(100vh - 4.5rem)" : "75vh"} />
      </div>
    </div>
  );
}

function Swatch({ token }: { token: DesignToken }) {
  return (
    <li className="flex items-center gap-2 rounded-lg border border-line bg-surface p-1.5" title={`${token.name}: ${token.value}`}>
      <span className="size-9 shrink-0 rounded-md ring-1 ring-black/10" style={{ background: token.hex }} aria-hidden />
      <span className="min-w-0"><span className="block truncate font-mono text-[11px]">{token.name.replace(/^--/, "")}</span><span className="block font-mono text-[10px] text-faint">{token.hex}</span></span>
    </li>
  );
}

const primitiveScale = /^--(?:blue|gray|cool-gray|red|green|yellow|orange|purple|teal|cyan|magenta)-\d+$/;
const colorRoles = new Set(["text", "border", "background", "bg", "icon", "link", "focus", "interactive", "support", "layer", "button", "field", "overlay", "surface", "brand"]);

function isSemanticColor(name: string) {
  return !primitiveScale.test(name) && !name.startsWith("--status-");
}

function semanticGroup(name: string) {
  const parts = name.replace(/^--/, "").split("-");
  return parts.find((part) => colorRoles.has(part)) ?? parts[0] ?? "other";
}

function Tokens({ tokens }: { tokens: DesignToken[] }) {
  const [query, setQuery] = useState("");
  const match = (token: DesignToken) => !query || token.name.toLowerCase().includes(query.toLowerCase()) || (token.hex ?? "").includes(query.toLowerCase());
  const colors = tokens.filter((token) => token.hex && match(token));
  const semantic = colors.filter((token) => isSemanticColor(token.name));
  const groups = new Map<string, DesignToken[]>();
  for (const token of semantic) {
    const key = semanticGroup(token.name);
    groups.set(key, [...(groups.get(key) ?? []), token]);
  }
  const primitives = colors.filter((token) => primitiveScale.test(token.name));
  const status = colors.filter((token) => token.name.startsWith("--status-"));
  const spacing = tokens.filter((token) => token.group === "spacing" && token.px !== undefined && match(token));
  const radius = tokens.filter((token) => token.group === "radius" && match(token));
  const shadows = tokens.filter((token) => token.group === "shadow" && match(token));
  const type = tokens.filter((token) => token.group === "type" && match(token));
  const motion = tokens.filter((token) => token.group === "motion" && match(token));
  return (
    <div className="space-y-6">
      <input className="input w-full max-w-sm" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a token or a color" aria-label="Find a token" />
      {[...groups].map(([group, list]) => <section key={group}><p className="section-title mb-2">Semantic colors: {group}</p><ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{list.map((token) => <Swatch key={token.name} token={token} />)}</ul></section>)}
      {status.length ? <section><p className="section-title mb-2">Status bands</p><ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{status.map((token) => <Swatch key={token.name} token={token} />)}</ul></section> : null}
      {primitives.length ? <section><p className="section-title mb-2">Color scales (use the semantic tokens first)</p><ul className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">{primitives.map((token) => <Swatch key={token.name} token={token} />)}</ul></section> : null}
      {type.length ? <section><p className="section-title mb-2">Type</p><ul className="space-y-1">{type.map((token) => <li key={token.name} className="flex items-baseline gap-3 border-b border-line py-1"><span className="w-48 shrink-0 font-mono text-[11px] text-faint">{token.name.replace(/^--type-/, "")}</span><span style={{ font: token.value.replace(/var\(--font-sans\)/, "'IBM Plex Sans', system-ui, sans-serif").replace(/var\(--font-mono\)/, "'IBM Plex Mono', monospace").replace(/var\(--font-serif\)/, "'IBM Plex Serif', serif") }}>The quick brown fox jumps over the lazy dog</span><span className="ms-auto hidden font-mono text-[10px] text-faint md:block">{token.value.replace(/var\(--font-\w+\)/, "")}</span></li>)}</ul></section> : null}
      {spacing.length ? <section><p className="section-title mb-2">Spacing (8px scale)</p><ul className="space-y-1">{spacing.map((token) => <li key={token.name} className="flex items-center gap-3 text-xs"><span className="w-28 font-mono text-faint">{token.name.replace(/^--/, "")}</span><span className="h-3 rounded-sm bg-brand-500" style={{ width: Math.min(token.px ?? 0, 320) }} /><span className="font-mono text-muted">{token.px}px</span></li>)}</ul></section> : null}
      {radius.length ? <section><p className="section-title mb-2">Corner radii</p><ul className="flex flex-wrap gap-4">{radius.map((token) => <li key={token.name} className="text-center text-xs"><span className="mx-auto block size-14 border-2 border-brand-500 bg-brand-50" style={{ borderRadius: token.value }} /><span className="mt-1 block font-mono text-[11px] text-faint">{token.name.replace(/^--radius-/, "")} {token.value}</span></li>)}</ul></section> : null}
      {shadows.length ? <section><p className="section-title mb-2">Shadows</p><ul className="flex flex-wrap gap-5">{shadows.map((token) => <li key={token.name} className="text-center text-xs"><span className="mx-auto block size-16 rounded-lg bg-surface" style={{ boxShadow: token.value.replace(/var\(--[\w-]+\)/g, "#e0e0e0") }} /><span className="mt-1.5 block font-mono text-[11px] text-faint">{token.name.replace(/^--shadow-/, "")}</span></li>)}</ul></section> : null}
      {motion.length ? <section><p className="section-title mb-2">Motion</p><ul className="grid gap-1 sm:grid-cols-2">{motion.map((token) => <li key={token.name} className="flex gap-3 text-xs"><span className="w-40 font-mono text-faint">{token.name.replace(/^--/, "")}</span><span className="font-mono text-muted">{token.value}</span></li>)}</ul></section> : null}
    </div>
  );
}

/** The design system, shown: what a stakeholder or a developer needs to see what "on design" means. The same files are what the UI audit checks the interface against. */
export function DesignSystem({ token, onAudit }: { token: string; onAudit?: () => void }) {
  const [info, setInfo] = useState<DesignOverview | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [component, setComponent] = useState("");
  const [screen, setScreen] = useState("");
  const [widget, setWidget] = useState("");
  const [recipe, setRecipe] = useState<{ name: string; text: string } | null>(null);
  const [group, setGroup] = useState("All");

  useEffect(() => {
    loadDesign(token).then((loaded) => { setInfo(loaded); setComponent(loaded.components.find((item) => item.page)?.name ?? ""); setScreen(loaded.handoff[0]?.path ?? ""); }, (reason) => setError(reason instanceof Error ? reason.message : "Could not load."));
  }, [token]);

  const groups = useMemo(() => ["All", ...new Set((info?.cards ?? []).map((card) => card.group).filter(Boolean))], [info]);
  if (!info) return error ? <p role="alert" className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">{error}</p> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading…</p>;
  const open = info.components.find((item) => item.name === component);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-3">
        <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl bg-fuchsia-50 text-fuchsia-700 ring-1 ring-fuchsia-200 dark:bg-fuchsia-950/40 dark:text-fuchsia-300 dark:ring-fuchsia-900"><PaletteIcon size={22} /></span>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">{info.name}</h1>
          <p className="mt-1 text-sm text-muted">The design system the interface is built to and audited against: {info.tokens.length} tokens, {info.components.length} components, {info.cards.length} specimens, {info.handoff.length} screen specs and {info.widgets.length ? info.widgets.length - 1 : 0} widgets. Pages are shown live; they load React from a CDN, so they need an internet connection.</p>
        </div>
        {onAudit ? <button type="button" className="btn btn-primary" onClick={onAudit}>Audit the UI against it</button> : null}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Design system">
        {tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)} className={cx("rounded-full border px-3.5 py-1.5 text-sm transition", tab === item.id ? "border-ink bg-ink text-surface" : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink")}>{item.label}</button>)}
      </div>

      {tab === "overview" ? <section className="card p-5"><Markdown text={info.readme} className="text-[13px]" /></section> : null}
      {tab === "tokens" ? <Tokens tokens={info.tokens} /> : null}

      {tab === "components" ? (
        <div className="grid gap-4 lg:grid-cols-[12rem_1fr]">
          <ul className="space-y-1">{info.components.map((item) => <li key={item.name}><button type="button" disabled={!item.page} onClick={() => setComponent(item.name)} className={cx("w-full rounded-lg px-3 py-1.5 text-left text-sm", component === item.name ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink", !item.page && "opacity-50")}>{item.name}</button></li>)}</ul>
          {open?.page ? <Frame src={`${info.baseUrl}${open.page}`} title={open.name} height="75vh" /> : <p className="text-sm text-muted">Pick a component.</p>}
        </div>
      ) : null}

      {tab === "specimens" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">{groups.map((name) => <button key={name} type="button" onClick={() => setGroup(name)} className={cx("rounded-full border px-3 py-1 text-xs", group === name ? "border-ink bg-ink text-surface" : "border-line text-muted hover:text-ink")}>{name}</button>)}</div>
          <div className="grid gap-4 md:grid-cols-2">
            {info.cards.filter((card) => group === "All" || card.group === group).map((card) => {
              const [width, height] = card.viewport.split("x").map(Number);
              return <figure key={card.path} className="rounded-xl border border-line bg-surface p-3"><figcaption className="mb-2"><span className="text-sm font-medium">{card.name}</span> <span className="text-xs text-muted">{card.subtitle}</span></figcaption><Frame src={`${info.baseUrl}${card.path}`} title={card.name} height={Math.min(Math.max(height || 240, 120), 520) * Math.min(1, 560 / (width || 700)) + 8} /></figure>;
            })}
          </div>
        </div>
      ) : null}

      {tab === "screens" ? (
        <div className="grid gap-4 lg:grid-cols-[14rem_1fr]">
          <ul className="space-y-1">{info.handoff.map((item) => <li key={item.path}><button type="button" onClick={() => setScreen(item.path)} className={cx("w-full rounded-lg px-3 py-1.5 text-left text-xs", screen === item.path ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>{item.name}</button></li>)}</ul>
          {screen ? <Frame src={`${info.baseUrl}${screen}`} title="Screen spec" height="80vh" /> : <p className="text-sm text-muted">Pick a screen.</p>}
        </div>
      ) : null}

      {tab === "widgets" ? (
        info.widgets.length ? (
          <Widgets widgets={info.widgets} baseUrl={info.baseUrl} selected={widget} onSelect={setWidget} />
        ) : <p className="text-sm text-muted">This design system has no widget library.</p>
      ) : null}

      {tab === "recipes" ? (
        <div className="grid gap-4 lg:grid-cols-[14rem_1fr]">
          <div><p className="mb-2 text-xs text-muted">Exact instructions for fixing one component everywhere. The audit gives them to the agent whenever it touches that component.</p><ul className="space-y-1">{info.recipes.map((item) => <li key={item.path}><button type="button" onClick={() => void loadDesignText(token, item.path).then((loaded) => setRecipe({ name: item.name, text: loaded.text }))} className={cx("w-full rounded-lg px-3 py-1.5 text-left text-sm", recipe?.name === item.name ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>{item.name}</button></li>)}</ul></div>
          {recipe ? <section className="card p-5"><Markdown text={recipe.text} className="text-[13px]" /></section> : <p className="text-sm text-muted">Pick a recipe.</p>}
        </div>
      ) : null}

      {tab === "rules" ? (
        <section className="space-y-3">
          <p className="text-sm text-muted">The audit checks every stylesheet in scope for these, and the diff for the guardrails.</p>
          <ul className="card divide-y divide-line overflow-hidden text-sm">
            {["Raw colors where a design token has exactly that color (a script fixes these when the token exists in the app)", "Spacing, font sizes, weights and radii off the scales", "Fonts other than IBM Plex Sans, Mono and Serif", "Disabled states dimmed with opacity or blocked with pointer-events", "Focus outlines removed", ...info.rules].map((rule) => <li key={rule} className="px-4 py-2">{rule}</li>)}
          </ul>
          <p className="text-xs text-faint">Guardrails: no library changes, no functional changes, no breaking changes. They are checked on the diff, and a file that breaks one is put back.</p>
        </section>
      ) : null}
    </div>
  );
}
