import { normalizeHex, rgbToHex, scales, suggestColor, type Token } from "./tokens.js";
import { parseStyle } from "./style.js";

export type FindingRule = "raw-color" | "off-scale-spacing" | "font-family" | "font-weight" | "font-size" | "radius" | "disabled-opacity" | "outline-removed" | "disabled-pointer-events" | "important";

export interface Finding {
  rule: FindingRule;
  severity: "error" | "warn" | "info";
  file: string;
  line: number;
  selector: string;
  property: string;
  value: string;
  message: string;
  /** What to write instead, in words. */
  suggestion?: string;
  /**
   * A change a script can make without changing how anything looks: a color replaced by the token that is exactly that color, where it is
   * written outside a function and the token exists in the app. Anything that would change the look is left to the agent and the person.
   */
  fix?: { offset: number; length: number; to: string };
}

export const ruleLabel: Record<FindingRule, string> = {
  "raw-color": "Raw color where a token exists",
  "off-scale-spacing": "Spacing off the 8px scale",
  "font-family": "Font not from the design system",
  "font-weight": "Font weight not in the type scale",
  "font-size": "Font size not in the type scale",
  radius: "Corner radius not in the scale",
  "disabled-opacity": "Disabled state dimmed with opacity",
  "outline-removed": "Focus outline removed",
  "disabled-pointer-events": "Disabled state blocked with pointer-events",
  important: "!important",
};

const spacingProperties = /^(margin|padding)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(gap|row-gap|column-gap|grid-gap)$/;
const plex = /ibm plex (sans|mono|serif)/i;
const disabledSelector = /:disabled|\[disabled\]|\.disabled\b|\.is-disabled\b|--disabled\b|aria-disabled/;
const sassFunctions = /\b(darken|lighten|mix|rgba?|hsla?|transparentize|opacify|saturate|desaturate|adjust-hue|scale-color|change-color|color|fade-in|fade-out|tint|shade)\s*\(/;

export interface ScanContext {
  tokens: Token[];
  /** The custom properties the application's own stylesheets define. A token the app does not define cannot be used by a script: the value would be empty. */
  definedInApp: Set<string>;
}

/** Everything in one stylesheet that departs from the design system. */
export function scanStyle(file: string, text: string, context: ScanContext): Finding[] {
  const found: Finding[] = [];
  const { spacing, radius } = scales(context.tokens);
  const typeSizes = new Set(context.tokens.filter((token) => token.group === "type").map((token) => Number(/(\d+)px\//.exec(token.value)?.[1])).filter(Boolean));
  const parsed = parseStyle(text);
  for (const declaration of parsed.declarations) {
    const { property, value, selector, line } = declaration;
    const base = { file, line, selector, property, value };
    const isVariableDefinition = property.startsWith("$") || property.startsWith("--");

    // Colors written as hex or opaque rgb(), outside any function, are what a token replaces.
    for (const match of value.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^()]*\)/g)) {
      const literal = match[0];
      const hex = literal.startsWith("#") ? normalizeHex(literal) : rgbToHex(literal);
      if (!hex) continue;
      const at = match.index ?? 0;
      const before = value.slice(0, at);
      const depth = (before.match(/\(/g)?.length ?? 0) - (before.match(/\)/g)?.length ?? 0);
      if (/url\([^)]*$/.test(before)) continue;
      const suggestion = suggestColor(context.tokens, hex);
      const token = suggestion?.token;
      const usable = Boolean(token && context.definedInApp.has(token));
      const safe = Boolean(suggestion?.exact && usable && depth === 0 && !isVariableDefinition && !sassFunctions.test(value) && !declaration.important);
      found.push({
        ...base,
        rule: "raw-color",
        severity: "warn",
        message: `${literal} is written as a color. ${suggestion ? (suggestion.exact ? `The design system has it exactly as ${token}.` : `The nearest token is ${token} (${suggestion.distance} steps away), which would change the color.`) : "There is no token near it."}${token && !usable ? ` ${token} is not defined in the application, so it cannot be used yet.` : ""}`,
        ...(token ? { suggestion: `var(${token})` } : {}),
        ...(safe ? { fix: { offset: declaration.offset + at, length: literal.length, to: `var(${token})` } } : {}),
      });
    }

    if (spacingProperties.test(property) && !/^(auto|inherit|initial|unset)$/.test(value)) {
      for (const match of value.matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
        const px = Math.abs(Number(match[1]));
        if (px === 0 || px === 1 || spacing.has(px)) continue;
        const nearest = [...spacing.keys()].sort((a, b) => Math.abs(a - px) - Math.abs(b - px))[0];
        found.push({ ...base, rule: "off-scale-spacing", severity: "warn", message: `${match[0]} is not on the spacing scale.`, ...(nearest !== undefined ? { suggestion: `var(${spacing.get(nearest)}) (${nearest}px)` } : {}) });
      }
    }

    if (property === "font-family" && !/^(inherit|initial|unset)$/.test(value) && !plex.test(value) && !/var\(--font-(sans|mono|serif)/.test(value)) {
      found.push({ ...base, rule: "font-family", severity: "warn", message: `${value} is not a font of the design system (IBM Plex Sans, Mono or Serif).`, suggestion: "var(--font-sans)" });
    }
    if (property === "font-weight" && /^\d+$/.test(value) && ![300, 400, 500, 600].includes(Number(value))) {
      found.push({ ...base, rule: "font-weight", severity: "warn", message: `Weight ${value} is not one of 300, 400, 500 and 600.`, suggestion: Number(value) >= 700 ? "600" : "400" });
    }
    if (property === "font-weight" && /^bold$/i.test(value)) found.push({ ...base, rule: "font-weight", severity: "warn", message: "bold is weight 700, which is not in the type scale.", suggestion: "600" });
    if (property === "font-size") {
      const px = /^(\d+(?:\.\d+)?)px$/.exec(value);
      if (px && typeSizes.size && !typeSizes.has(Number(px[1]))) found.push({ ...base, rule: "font-size", severity: "warn", message: `${value} is not a size of the type scale (${[...typeSizes].sort((a, b) => a - b).join(", ")}px).` });
    }
    if (property === "border-radius" || /^border-(top|bottom)-(left|right)-radius$/.test(property)) {
      for (const match of value.matchAll(/(\d+(?:\.\d+)?)px/g)) {
        const px = Number(match[1]);
        if (px === 0 || radius.has(px) || px >= 999) continue;
        found.push({ ...base, rule: "radius", severity: "warn", message: `${match[0]} is not a corner radius of the design system (${[...radius.keys()].join(", ")}px).`, suggestion: `var(${radius.get([...radius.keys()].sort((a, b) => Math.abs(a - px) - Math.abs(b - px))[0])})` });
      }
    }
    if (property === "opacity" && disabledSelector.test(selector) && Number(value) < 1) {
      found.push({ ...base, rule: "disabled-opacity", severity: "error", message: "A disabled control is dimmed with opacity. The design system sets the fill and the label color instead, and never uses opacity: it washes out the icon and the focus ring." });
    }
    if (property === "pointer-events" && /^none$/.test(value) && disabledSelector.test(selector)) {
      found.push({ ...base, rule: "disabled-pointer-events", severity: "warn", message: "A disabled control is blocked with pointer-events: none, so its not-allowed cursor never shows. Use the disabled attribute and cursor: not-allowed." });
    }
    if ((property === "outline" || property === "outline-width") && /^(none|0|0px)$/.test(value) && /:focus/.test(selector)) {
      found.push({ ...base, rule: "outline-removed", severity: "error", message: "The focus outline is removed. The design system shows one 2px focus ring everywhere, and never removes it." });
    }
    if (declaration.important) found.push({ ...base, rule: "important", severity: "info", message: "!important is used." });
  }
  return found;
}

/** The scripted fixes among the findings, applied to the text, last first so every offset stays right. Returns the new text and how many were applied. */
export function applyFixes(text: string, findings: Finding[]): { text: string; applied: number } {
  const fixes = findings.map((finding) => finding.fix).filter((fix): fix is NonNullable<Finding["fix"]> => Boolean(fix)).sort((a, b) => b.offset - a.offset);
  let out = text;
  let applied = 0;
  let floor = Infinity;
  for (const fix of fixes) {
    if (fix.offset + fix.length > floor) continue;
    out = out.slice(0, fix.offset) + fix.to + out.slice(fix.offset + fix.length);
    floor = fix.offset;
    applied += 1;
  }
  return { text: out, applied };
}

export function summarize(findings: Finding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const finding of findings) out[finding.rule] = (out[finding.rule] ?? 0) + 1;
  return out;
}

/** The custom properties a stylesheet defines (--name: value), for the check that a token exists in the application. */
export function customPropertiesIn(text: string): string[] {
  return [...parseStyle(text).declarations.filter((declaration) => declaration.property.startsWith("--")).map((declaration) => declaration.property)];
}
