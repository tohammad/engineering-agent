/** A probe whose line has been found in the file, ready to be set in a running service. */
export interface ResolvedProbe {
  step: string;
  /** The file, as an absolute path. */
  file: string;
  /** The line to stop at, counting from 1. */
  line: number;
  id?: string;
  capture: string;
}

/** What a probe reports when execution reaches its line. */
export interface ProbeEvent {
  step: string;
  /** The id of the run, as text; empty when the probe has no id or it gave nothing. */
  id: string;
  data?: unknown;
  /** Set when the capture expression failed there (for example a name that does not exist at that line). */
  error?: string;
}

/** A connection to one service's debugger, with its probes set. */
export interface ProbeSession {
  close(): Promise<void>;
}

export interface AttachOptions {
  port: number;
  probes: ResolvedProbe[];
  onEvent: (event: ProbeEvent) => void;
  /** Called once when the connection is lost, so the runner can try again later. */
  onClose: (reason: string) => void;
}

/** An id that came out as nothing useful. */
export const emptyId = (value: unknown): string => {
  const text = value === undefined || value === null ? "" : String(value).trim();
  return ["undefined", "null", "None", "nan"].includes(text) ? "" : text;
};
