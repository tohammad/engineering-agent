/**
 * A test kit: how to test one story or bug by hand or automatically. It lists what to set up, then steps that each send something (a Kafka
 * message) and say which log lines prove it worked. Kits are files in the application's folder (test-kits/<KEY>.yaml), so a story's own
 * details never live in the engine.
 */

export interface TestKitVariable {
  /** Used as {name} in keys, messages and expected lines. */
  name: string;
  label: string;
  default?: string;
}

export interface TestKitLink {
  label: string;
  url: string;
}

/** A Kafka message to send. Text in key and value may hold {variable}; value may be an object, sent as JSON. */
export interface TestKitKafkaSend {
  /** A cluster id from kafka.yaml. Absent: the first cluster that allows sending. */
  cluster?: string;
  topic: string;
  key?: string;
  value: unknown;
}

/** A line that must appear in a service's log. */
export interface TestKitLogCheck {
  /** Text the line must contain, with {variable}. */
  contains: string;
  /** Local runs: the services.yaml id whose log file is read. */
  service?: string;
  /** Datadog runs: the logs.yaml service id to search. Absent: every service. */
  logService?: string;
}

export interface TestKitStep {
  id: string;
  title: string;
  /** What the person does first, by hand. */
  before?: string;
  send?: { kafka: TestKitKafkaSend };
  expect: TestKitLogCheck[];
  /** How long to wait for the expected lines. */
  waitSeconds: number;
  /** What else to look at: documents, screens. Shown, not checked. */
  note?: string;
}

export interface TestKit {
  key: string;
  title: string;
  summary?: string;
  links: TestKitLink[];
  variables: TestKitVariable[];
  /** Things to do once before the first step. */
  setup: string[];
  steps: TestKitStep[];
}

export type TestKitStepStatus = "passed" | "failed" | "manual-pass" | "manual-fail";

export interface TestKitStepResult {
  status: TestKitStepStatus;
  at: string;
  /** What happened, in a sentence. */
  detail: string;
  /** The log lines that matched, shortened. */
  evidence: string[];
  by: string;
}

/** Results of a kit in one environment: local, or a logs.yaml environment such as dev or uat. */
export interface TestKitEnvironmentResults {
  startedAt: string;
  /** Local runs: how far each service's log file was when the session started, so a check without a message reads from there. */
  logOffsets: Record<string, number>;
  steps: Record<string, TestKitStepResult>;
}

export interface TestKitResults {
  key: string;
  environments: Record<string, TestKitEnvironmentResults>;
}

export interface TestKitEnvironment {
  id: string;
  label: string;
  /** local: sends messages and reads log files. Otherwise checks are searched in Datadog and messages are not sent. */
  kind: "local" | "logs";
  ready: boolean;
  detail?: string;
}
