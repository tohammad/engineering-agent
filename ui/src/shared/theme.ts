/** The accent colour of the console, worked out from one brand colour so an installation can set just that. */

const parse = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [parse(a), parse(b)];
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
/** Relative luminance, 0 (black) to 1 (white). */
const luminance = (hex: string) => {
  const [r, g, b] = parse(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** White or near-black, whichever reads better on this colour. */
export const onColour = (hex: string) => (luminance(hex) > 0.4 ? "#10151c" : "#ffffff");

export interface Shades {
  "50": string;
  "100": string;
  "500": string;
  "600": string;
  "700": string;
  onBrand: string;
}

export function shadesFor(brand: string, dark: boolean): Shades {
  if (!dark) {
    const base = brand;
    return { "50": mix("#ffffff", base, 0.08), "100": mix("#ffffff", base, 0.18), "500": mix(base, "#ffffff", 0.12), "600": base, "700": mix(base, "#000000", 0.2), onBrand: onColour(base) };
  }
  const base = mix(brand, "#ffffff", 0.18);
  return { "50": mix("#0d1117", brand, 0.16), "100": mix("#0d1117", brand, 0.28), "500": mix(brand, "#ffffff", 0.3), "600": base, "700": mix(brand, "#ffffff", 0.55), onBrand: onColour(base) };
}

export type ThemeMode = "system" | "light" | "dark";

/** Accent colours a person can pick instead of the installation's own. "brand" is the installation's colour (or the default green). */
export const accents = { brand: "", teal: "#0f6e56", blue: "#0049C0", violet: "#6d3fc0", orange: "#b85208", rose: "#be1e5a" } as const;
export type Accent = keyof typeof accents;

export const isAccent = (value: unknown): value is Accent => typeof value === "string" && value in accents;
export const isMode = (value: unknown): value is ThemeMode => value === "system" || value === "light" || value === "dark";

/**
 * Puts the chosen look on the page: dark or light (following the system while "system" is chosen), and the accent shades.
 * Returns a function that stops following the system.
 */
export function applyTheme(mode: ThemeMode, accent: Accent, installationBrand?: string) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const set = () => {
    const dark = mode === "dark" || (mode === "system" && media.matches);
    root.classList.toggle("dark", dark);
    const brand = accent === "brand" ? installationBrand : accents[accent];
    const keys = ["50", "100", "500", "600", "700"] as const;
    if (brand && /^#[0-9a-fA-F]{6}$/.test(brand)) {
      const shades = shadesFor(brand, dark);
      for (const key of keys) root.style.setProperty(`--color-brand-${key}`, shades[key]);
      root.style.setProperty("--color-on-brand", shades.onBrand);
    } else {
      for (const key of keys) root.style.removeProperty(`--color-brand-${key}`);
      root.style.removeProperty("--color-on-brand");
    }
  };
  set();
  if (mode !== "system") return () => undefined;
  media.addEventListener("change", set);
  return () => media.removeEventListener("change", set);
}
