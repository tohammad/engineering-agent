import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { defaultSecurity, SecuritySettings } from "../security/settings.js";
import { defaultEpics, EpicPolicy, normalizeEpics } from "./epics.js";
import { defaultReviews, normalizeReviews, type ReviewsPolicy } from "../../features/pr-report/profile.js";
import { normalizeTesting, noTesting, TestingPolicy } from "./testing.js";
import { normalizeTicketRules, TicketRules } from "./tickets.js";
import { normalizeScreens, ScreenCatalogue } from "./screens.js";
import { FieldPlan, normalizeFieldPlan } from "./fields.js";
import { DataGuidePolicy, normalizeData } from "./data.js";
import { UiAuditPolicy, normalizeUiAudit } from "./ui-audit.js";
import { UiVerifyPolicy, normalizeUiVerify } from "./ui-verify.js";
import { applyPortsFile } from "../services/settings.js";

/**
 * What an application says about how work on it is done. It lives in the application's own folder (policy.yaml), so a
 * product's formats and rules are written by the product and not in the engine. Anything the file leaves out falls
 * back to the engine's generic default.
 */
export interface ApplicationPolicy {
  tickets: TicketRules;
  /** What using a tool costs here, when it differs from the engine's note: level, summary, and whether to warn. */
  costs: Record<string, { level?: string; summary?: string; warn?: boolean }>;
  /** How the agent treats secrets and sensitive environments for this application. */
  security: SecuritySettings;
  /** The application's catalogue of test data scenarios. */
  testing: TestingPolicy;
  /** How stories made from a requirement document are created: their labels, branch, and how many. */
  epics: EpicPolicy;
  /** How pull requests are judged here: the profiles (kinds of change), and which files get which. */
  reviews: ReviewsPolicy;
  /** The screens the agent may take a picture of for a story. Absent when the application offers none. */
  screens?: ScreenCatalogue;
  /** The tracker fields the agent may fill, and the team's conventions for their values. Absent when the application names none. */
  fields?: FieldPlan;
  /** What the data guide may read from the application's database. Absent when the application offers no data questions. */
  data?: DataGuidePolicy;
  /** How the application's interface is audited against its design system, and what an audit may never change. Absent when the application offers no UI audit. */
  uiAudit?: UiAuditPolicy;
  /** How the live interface is tested and fixed in a loop (sign in, look, fix, look again, pull request). Absent when the application offers none. */
  uiVerify?: UiVerifyPolicy;
}

/** Reads applications/<id>/policy.yaml. A missing file means the engine's defaults apply. */
export function readApplicationPolicy(dir: string | undefined): ApplicationPolicy | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "policy.yaml");
  if (!fs.existsSync(file)) return undefined;
  let raw: Record<string, any> | null;
  try {
    raw = yaml.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  raw = applyPortsFile(raw, dir, file);
  const costs: ApplicationPolicy["costs"] = {};
  for (const [id, value] of Object.entries((raw?.costs ?? {}) as Record<string, Record<string, unknown>>)) {
    const level = value?.level === undefined ? undefined : String(value.level);
    if (level !== undefined && !["free", "licensed", "metered", "infrastructure"].includes(level)) throw new Error(`${file} costs.${id}.level is "${level}". Use free, licensed, metered, or infrastructure.`);
    costs[id] = { ...(level ? { level } : {}), ...(value?.summary ? { summary: String(value.summary) } : {}), ...(typeof value?.warn === "boolean" ? { warn: value.warn } : {}) };
  }
  const security = raw?.security ?? {};
  const mode = security.secrets === undefined ? defaultSecurity.secrets : String(security.secrets).toLowerCase();
  if (!["confirm", "block", "mask", "off"].includes(mode)) throw new Error(`${file} security.secrets is "${mode}". Use confirm, block, mask, or off.`);
  const extraPatterns = (Array.isArray(security.extra_patterns) ? security.extra_patterns : []).map((item: Record<string, unknown>, index: number) => {
    const name = String(item?.name ?? "").trim();
    const regex = String(item?.regex ?? "").trim();
    if (!name || !regex) throw new Error(`${file} security.extra_patterns[${index}] needs a name and a regex.`);
    try {
      new RegExp(regex, "g");
    } catch {
      throw new Error(`${file} security.extra_patterns[${index}] (${name}) has "${regex}", which is not a valid regular expression.`);
    }
    return { name, regex };
  });
  const sensitive = Array.isArray(security.sensitive_environments) ? security.sensitive_environments.map((item: unknown) => String(item).trim().toLowerCase()).filter(Boolean) : defaultSecurity.sensitiveEnvironments;
  return { tickets: normalizeTicketRules(raw?.tickets, file), costs, testing: raw?.testing ? normalizeTesting(raw.testing, file) : noTesting, epics: raw?.epics ? normalizeEpics(raw.epics, file) : defaultEpics, reviews: raw?.reviews ? normalizeReviews(raw.reviews, file) : defaultReviews, security: { secrets: mode as SecuritySettings["secrets"], extraPatterns, sensitiveEnvironments: sensitive }, ...(raw?.screens ? { screens: normalizeScreens(raw.screens, file) } : {}), ...(raw?.fields ? { fields: normalizeFieldPlan(raw.fields, file) } : {}), ...(raw?.data ? { data: normalizeData(raw.data, file) } : {}), ...(raw?.ui_audit ? { uiAudit: normalizeUiAudit(raw.ui_audit, file) } : {}), ...(raw?.ui_verify ? { uiVerify: normalizeUiVerify(raw.ui_verify, file) } : {}) };
}
