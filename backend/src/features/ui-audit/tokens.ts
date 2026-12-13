/** One design token: a custom property of the design system's stylesheet. */
export interface Token {
  name: string;
  /** As written. */
  value: string;
  group: "color" | "spacing" | "radius" | "shadow" | "type" | "font" | "motion" | "other";
  /** For a color: the hex it comes to, with references followed. */
  hex?: string;
  /** For spacing and radius: the size in pixels. */
  px?: number;
}

const hexPattern = /^#([0-9a-f]{3,8})$/i;

/** #abc, #aabbcc and #aabbccdd to #aabbcc (opaque only), lower case. Anything else is null. */
export function normalizeHex(value: string): string | null {
  const match = hexPattern.exec(value.trim());
  if (!match) return null;
  const digits = match[1].toLowerCase();
  if (digits.length === 3) return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
  if (digits.length === 6) return `#${digits}`;
  if (digits.length === 8 && digits.endsWith("ff")) return `#${digits.slice(0, 6)}`;
  return null;
}

/** rgb(r, g, b) and rgba(r, g, b, 1) to hex. A color with transparency has no token to match, so it is null. */
export function rgbToHex(value: string): string | null {
  const match = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(value.trim());
  if (!match) return null;
  const alpha = match[4] === undefined ? 1 : match[4].endsWith("%") ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
  if (alpha !== 1) return null;
  const parts = [match[1], match[2], match[3]].map(Number);
  if (parts.some((part) => part > 255)) return null;
  return `#${parts.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

function groupOf(name: string, value: string): Token["group"] {
  if (/^--spacing-/.test(name)) return "spacing";
  if (/^--radius-/.test(name)) return "radius";
  if (/^--shadow-/.test(name)) return "shadow";
  if (/^--type-/.test(name)) return "type";
  if (/^--font-/.test(name)) return "font";
  if (/^--(dur|ease)-/.test(name)) return "motion";
  if (/^#[0-9a-f]{3,8}$/i.test(value.trim()) || /^rgba?\(/i.test(value.trim()) || /^var\(--/.test(value.trim())) return "color";
  return "other";
}

/** The custom properties of the first :root block of the design system's stylesheet, with colors resolved and sizes read. */
export function parseTokens(css: string): Token[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const root = /:root\s*\{([^}]*)\}/.exec(clean);
  if (!root) return [];
  const raw = new Map<string, string>();
  for (const match of root[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) raw.set(match[1], match[2].trim());
  const resolve = (name: string, seen = new Set<string>()): string | null => {
    const value = raw.get(name);
    if (value === undefined || seen.has(name)) return null;
    seen.add(name);
    const reference = /^var\((--[\w-]+)(?:\s*,[^)]*)?\)$/.exec(value);
    if (reference) return resolve(reference[1], seen);
    return normalizeHex(value) ?? rgbToHex(value);
  };
  return [...raw].map(([name, value]) => {
    const group = groupOf(name, value);
    const token: Token = { name, value, group };
    if (group === "color") {
      const hex = resolve(name);
      if (hex) token.hex = hex;
    }
    const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
    if (px && (group === "spacing" || group === "radius")) token.px = Number(px[1]);
    return token;
  });
}

const channel = (hex: string, at: number) => parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16);
const distance = (a: string, b: string) => Math.sqrt([0, 1, 2].reduce((sum, at) => sum + (channel(a, at) - channel(b, at)) ** 2, 0));

export interface ColorMatch {
  token: string;
  /** The same color exactly: using the token changes nothing on screen. */
  exact: boolean;
  /** How far the nearest is, in RGB steps (0 to 441). */
  distance: number;
}

/** A numbered swatch such as --blue-60. Named roles (text, border, interactive) are preferred over these. */
const primitiveScale = /^--(?:blue|gray|cool-gray|red|green|yellow|orange|purple|teal|cyan|magenta)-\d+$/;

/** A named color role. Status bands and the numbered scales are not roles. */
function isSemanticColor(name: string): boolean {
  return !primitiveScale.test(name) && !name.startsWith("--status-");
}

/**
 * The token for a color. An exact match is preferred from a named role before a primitive scale, as a design system says. When
 * nothing is exact the nearest is offered, and it is never applied by a script because it would change the color.
 */
export function suggestColor(tokens: Token[], hex: string): ColorMatch | null {
  const target = normalizeHex(hex);
  if (!target) return null;
  const colors = tokens.filter((token) => token.hex);
  const exact = colors.filter((token) => token.hex === target);
  if (exact.length) {
    const semantic = exact.find((token) => isSemanticColor(token.name));
    return { token: (semantic ?? exact[0]).name, exact: true, distance: 0 };
  }
  let best: { token: Token; distance: number } | null = null;
  for (const token of colors.filter((item) => isSemanticColor(item.name) || primitiveScale.test(item.name))) {
    const d = distance(target, token.hex!);
    if (!best || d < best.distance) best = { token, distance: d };
  }
  return best ? { token: best.token.name, exact: false, distance: Math.round(best.distance) } : null;
}

/** The sizes the design system allows for spacing, and for corners. */
export function scales(tokens: Token[]) {
  const spacing = tokens.filter((token) => token.group === "spacing" && token.px !== undefined);
  const radius = tokens.filter((token) => token.group === "radius" && token.px !== undefined);
  return { spacing: new Map(spacing.map((token) => [token.px!, token.name])), radius: new Map(radius.map((token) => [token.px!, token.name])) };
}
