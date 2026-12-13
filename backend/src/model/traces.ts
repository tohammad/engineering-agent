/**
 * Flow traces: what each step of a flow received and produced, recorded while a person is looking, so a flow can be followed and explained.
 * A profile (traces.yaml of an application) names the checkpoints of one flow. The engine records them without any change to the application:
 * while the profile is switched on in the console it attaches to each service's debug port and sets logpoints, which report a value
 * when execution reaches a line and never stop the program.
 */

/** Where in a service a checkpoint is, and what to record there. Everything application-specific is here, in the application's own configuration. */
export interface TraceProbe {
  /** The id of a service in the application's services.yaml. Its debug_port is where the engine attaches. */
  service: string;
  /** The source file, relative to the service's folder (cwd in services.yaml). Its extension says the language: .js .mjs .cjs .ts for Node, .py for Python. */
  file: string;
  /** The text of the line to stop at: the first line of the file that contains it. The checkpoint is reported when execution reaches that line, before it runs. Finding the line by its text keeps the probe right when the file changes. */
  find: string;
  /** An expression, in the language of the file, for the id of the run (for example the supplier's id). Optional: without it, or when it gives nothing, the step joins the most recent run of the flow. */
  id?: string;
  /** An expression, in the language of the file, for what to record. In Python do not write curly braces: use dict(...) and list(...) (a logpoint uses braces for its expressions). */
  capture: string;
}


export interface TraceCheckpoint {
  /** The name the service sends with its event. */
  id: string;
  label: string;
  /** Which service passes it, for the reader (not checked). */
  service: string;
  /** Why this step exists and what to look at in it, in plain words. */
  explanation: string;
  /** Where it is in the code, for example "api/src/controllers/addressController.js:182". */
  where?: string;
  /** Another checkpoint of the same trace to compare this one with: the console then shows what changed between the two. */
  compareWith?: string;
  /** How to record it. A checkpoint without one is never reported; the flow can still be followed up to it. */
  probe?: TraceProbe;
}

export interface TraceProfile {
  id: string;
  label: string;
  description: string;
  /** The checkpoints in the order the flow passes them. */
  checkpoints: TraceCheckpoint[];
}

export interface TraceEvent {
  step: string;
  /** When the service passed it, as that service's clock says (ISO). Events are shown in this order. */
  at: string;
  service?: string;
  /** What was received or produced. Secrets are removed before it is kept. */
  data: unknown;
  /** True when the data was cut to the size limit. */
  truncated?: boolean;
}

export interface TraceRecord {
  /** The id the flow works under (for example the supplier's id), unique within its flow. */
  id: string;
  flow: string;
  startedAt: string;
  updatedAt: string;
  events: TraceEvent[];
  /** Who was recording when it started (their email). A person sees only their own traces; an administrator sees all. */
  owner?: string;
}

export interface TraceSummary {
  id: string;
  flow: string;
  startedAt: string;
  updatedAt: string;
  steps: number;
  owner?: string;
}

/** Whether a checkpoint's probe is ready to report while a flow is being recorded, and if not, why, in plain words. */
export interface ProbeStatus {
  state: "armed" | "waiting" | "problem";
  detail: string;
  /** Where the probe is, once its line was found (file:line). */
  where?: string;
}

export interface TraceRecording {
  on: boolean;
  /** Who switched it on (their email). While it is on, what is recorded belongs to them. */
  by?: string;
  /** When it switches itself off (ISO), while it is on. */
  until?: string;
}

export interface ApplicationTraces {
  profiles: TraceProfile[];
}
