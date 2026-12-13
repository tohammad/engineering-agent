import { request } from "./client";

export interface AboutAgent {
  id: string;
  name: string;
  group: "pipeline" | "assistant";
  purpose: string;
  trigger: string;
  how: "agent" | "script" | "mixed";
  phase?: string;
  access: string;
  reads: string;
  produces: string;
  guardrails: string[];
  where: string[];
}

export interface About {
  agents: AboutAgent[];
  engines: Array<{ id: string; name: string; library: string; purpose: string; notes: string[]; where: string[] }>;
  integrations: Array<{ id: string; name: string; purpose: string; how: string; where: string[] }>;
  libraries: Array<{ name: string; area: "backend" | "ui"; kind: "runtime" | "on demand" | "build"; version?: string; purpose: string }>;
  layers: Array<{ id: string; name: string; purpose: string; where: string }>;
  principles: string[];
  phases: Array<{ phase: string; readOnly: boolean }>;
}

export const loadAbout = (token: string) => request<About>("/api/about", token);
