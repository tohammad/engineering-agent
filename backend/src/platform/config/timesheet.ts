import fs from "node:fs";
import path from "node:path";
import type { ApplicationTimesheet } from "../../model/timesheet.js";
import { readYaml } from "./util.js";

/** Reads applications/<id>/timesheet.yaml. A missing file means this application has no timesheet. */
export function readApplicationTimesheet(dir: string | undefined): ApplicationTimesheet | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "timesheet.yaml");
  if (!fs.existsSync(file)) return undefined;
  const raw = (readYaml(file, {}) ?? {}) as { enabled?: boolean; timezone?: string; weekday_activity?: string };
  const timezone = String(raw.timezone ?? "UTC").trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
  } catch {
    throw new Error(`${file}: timezone "${timezone}" is not a known time zone.`);
  }
  const weekdayActivity = String(raw.weekday_activity ?? "").trim().slice(0, 200);
  return { enabled: raw.enabled !== false, timezone, weekdayActivity };
}
