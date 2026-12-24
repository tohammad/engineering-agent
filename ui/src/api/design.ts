import { request } from "./client";

export interface DesignToken {
  name: string;
  value: string;
  group: "color" | "spacing" | "radius" | "shadow" | "type" | "font" | "motion" | "other";
  hex?: string;
  px?: number;
}

export interface DesignOverview {
  application: string;
  applications: Array<{ id: string; name: string }>;
  name: string;
  readme: string;
  tokens: DesignToken[];
  components: Array<{ name: string; page?: string }>;
  cards: Array<{ name: string; group: string; subtitle: string; viewport: string; path: string }>;
  handoff: Array<{ name: string; path: string }>;
  recipes: Array<{ name: string; path: string }>;
  widgets: Array<{ name: string; path: string }>;
  rules: string[];
  screenshots: number;
  /** Where the design system's pages are served for frames: a path with a short-lived signed token in it. */
  baseUrl: string;
}

export const loadDesign = (token: string, app?: string) => request<DesignOverview>(`/api/design${app ? `?app=${encodeURIComponent(app)}` : ""}`, token);
export const loadDesignText = (token: string, path: string, app?: string) => request<{ path: string; text: string }>(`/api/design/text?path=${encodeURIComponent(path)}${app ? `&app=${encodeURIComponent(app)}` : ""}`, token);
