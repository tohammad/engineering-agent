import { request } from "./client";

export interface TraceCheckpoint {
  id: string;
  label: string;
  service: string;
  explanation: string;
  where?: string;
  compareWith?: string;
}

/** Whether a checkpoint's probe is attached to its service while the flow is recorded. */
export interface ProbeStatus {
  state: "armed" | "waiting" | "problem";
  detail: string;
  where?: string;
}

export interface TraceRecording {
  on: boolean;
  /** When it switches itself off (ISO), while it is on. */
  until?: string;
}

export interface TraceProfile {
  id: string;
  label: string;
  description: string;
  checkpoints: TraceCheckpoint[];
  recording: TraceRecording;
  /** By checkpoint id; empty while the flow is not recorded. */
  probes?: Record<string, ProbeStatus>;
}

export interface TraceSummary {
  id: string;
  flow: string;
  startedAt: string;
  updatedAt: string;
  steps: number;
}

export interface TraceEvent {
  step: string;
  at: string;
  service?: string;
  data: unknown;
  truncated?: boolean;
}

export interface TraceRecord {
  id: string;
  flow: string;
  startedAt: string;
  updatedAt: string;
  events: TraceEvent[];
}

export const loadTraces = (token: string, flow?: string) =>
  request<{ profiles: TraceProfile[]; flow: string; traces: TraceSummary[]; maxRecordingMinutes: number }>(`/api/traces${flow ? `?flow=${encodeURIComponent(flow)}` : ""}`, token);

export const loadTrace = (token: string, flow: string, id: string) =>
  request<{ trace: TraceRecord; profile: Omit<TraceProfile, "recording"> }>(`/api/traces/item?flow=${encodeURIComponent(flow)}&id=${encodeURIComponent(id)}`, token);

/** Records a flow for some minutes, or stops it with 0. */
export const setTraceRecording = (token: string, flow: string, minutes: number) =>
  request<{ recording: TraceRecording }>("/api/traces/recording", token, { method: "POST", body: JSON.stringify({ flow, minutes }) });

export const deleteTrace = (token: string, flow: string, id: string) =>
  request<{ removed: boolean }>(`/api/traces?flow=${encodeURIComponent(flow)}&id=${encodeURIComponent(id)}`, token, { method: "DELETE" });
