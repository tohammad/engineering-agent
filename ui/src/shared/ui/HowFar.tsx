import { Catalog } from "../../api";

const key = "engineering-agent-how-far";
/** The workflow modes offered where stories are started quickly. The full form has the rest. */
const offered = ["full", "pr-only", "code-only", "analysis"];

/** How far this browser last asked the agent to take a story. */
export function readHowFar() {
  try {
    const saved = localStorage.getItem(key) ?? "";
    return offered.includes(saved) ? saved : "full";
  } catch {
    return "full";
  }
}

/** Chooses how far the agent takes a story, and remembers it for next time. */
export function HowFar({ catalog, value, onChange, className = "input" }: { catalog: Catalog; value: string; onChange: (value: string) => void; className?: string }) {
  const change = (next: string) => {
    try {
      localStorage.setItem(key, next);
    } catch {
      // Remembering is a convenience only.
    }
    onChange(next);
  };
  return (
    <select className={className} value={value} onChange={(event) => change(event.target.value)} aria-label="How far to take it" title={catalog.modes.find((mode) => mode.id === value)?.summary}>
      {catalog.modes.filter((mode) => offered.includes(mode.id)).map((mode) => <option key={mode.id} value={mode.id}>{mode.id === "full" ? "Full workflow" : mode.label}</option>)}
    </select>
  );
}
