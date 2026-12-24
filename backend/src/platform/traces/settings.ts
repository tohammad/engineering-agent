import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import type { ApplicationTraces, TraceCheckpoint, TraceProbe, TraceProfile } from "../../model/traces.js";

const idPattern = /^[\w.-]+$/;

/** Reads applications/<id>/traces.yaml. A missing file means this application has no flows to trace. */
export function readApplicationTraces(dir: string | undefined): ApplicationTraces | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "traces.yaml");
  if (!fs.existsSync(file)) return undefined;
  return normalizeTraces((yaml.parse(fs.readFileSync(file, "utf8")) ?? {}) as RawTraces, file);
}

export function normalizeTraces(raw: RawTraces, source = "traces.yaml"): ApplicationTraces {
  const profiles: TraceProfile[] = [];
  for (const entry of raw.profiles ?? []) {
    const id = String(entry.id ?? "").trim();
    if (!idPattern.test(id)) throw new Error(`${source}: every profile needs an id of letters, digits, dot, dash or underscore (got "${entry.id ?? ""}").`);
    if (profiles.some((item) => item.id === id)) throw new Error(`${source}: profile "${id}" is listed twice.`);
    const checkpoints: TraceCheckpoint[] = [];
    for (const step of entry.checkpoints ?? []) {
      const stepId = String(step.id ?? "").trim();
      if (!idPattern.test(stepId)) throw new Error(`${source}: profile ${id} has a checkpoint with an invalid id (got "${step.id ?? ""}").`);
      if (checkpoints.some((item) => item.id === stepId)) throw new Error(`${source}: profile ${id} lists checkpoint "${stepId}" twice.`);
      checkpoints.push({
        id: stepId,
        label: String(step.label ?? stepId).trim() || stepId,
        service: String(step.service ?? "").trim(),
        explanation: String(step.explanation ?? "").trim(),
        ...(step.where ? { where: String(step.where).trim() } : {}),
        ...(step.compare_with ? { compareWith: String(step.compare_with).trim() } : {}),
        ...(step.probe ? { probe: readProbe(step.probe, `${source}: checkpoint ${stepId} of ${id}`) } : {}),
      });
    }
    // A comparison needs the checkpoint it names, and a step cannot be compared with itself or with a later one.
    checkpoints.forEach((step, index) => {
      if (!step.compareWith) return;
      const at = checkpoints.findIndex((item) => item.id === step.compareWith);
      if (at < 0 || at >= index) throw new Error(`${source}: checkpoint ${step.id} of ${id} compares with "${step.compareWith}", which must be an earlier checkpoint of the same profile.`);
    });
    profiles.push({ id, label: String(entry.label ?? id).trim() || id, description: String(entry.description ?? "").trim(), checkpoints });
  }
  return { profiles };
}

/** The languages a probe can be set in, by the extension of its file. */
export const probeLanguage = (file: string): "node" | "python" | undefined => (/\.(m?js|cjs|ts)$/i.test(file) ? "node" : /\.py$/i.test(file) ? "python" : undefined);

function readProbe(raw: NonNullable<RawProbeCheckpoint["probe"]>, where: string): TraceProbe {
  const service = String(raw.service ?? "").trim();
  const file = String(raw.file ?? "").trim();
  const find = String(raw.find ?? "").trim();
  const capture = String(raw.capture ?? "").trim();
  for (const [name, value] of [["service", service], ["file", file], ["find", find], ["capture", capture]]) if (!value) throw new Error(`${where} has a probe without ${name}.`);
  if (!probeLanguage(file)) throw new Error(`${where} has a probe on "${file}", which is not a Node (.js .mjs .cjs .ts) or Python (.py) file.`);
  if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw new Error(`${where} has a probe file that is not inside the workspace folder.`);
  // A Python logpoint reads curly braces as the start of an expression, so a dict or set written in the expression would be cut in the middle.
  if (probeLanguage(file) === "python" && /[{}]/.test(`${capture}${raw.id ?? ""}`)) throw new Error(`${where} has a Python expression with curly braces. Write dict(...) and list(...) instead.`);
  const id = raw.id === undefined ? "" : String(raw.id).trim();
  return { service, file, find, ...(id ? { id } : {}), capture };
}

type RawProbeCheckpoint = NonNullable<RawTraces["profiles"]>[number]["checkpoints"] extends Array<infer Item> | undefined ? Item : never;

export interface RawTraces {
  profiles?: Array<{
    id?: string; label?: string; description?: string;
    checkpoints?: Array<{ id?: string; label?: string; service?: string; explanation?: string; where?: string; compare_with?: string; probe?: { service?: string; file?: string; find?: string; id?: string; capture?: string } }>;
  }>;
}
