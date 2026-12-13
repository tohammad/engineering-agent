import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { currentUsageContext } from "../usage/context.js";
import { categoryLabel, defaultPrivacy, maskText, privacyCategories, totalFound, type PrivacyCategory, type PrivacySettings } from "./masker.js";

export { categoryLabel, defaultPrivacy, maskText, privacyCategories, totalFound };
export type { PrivacyCategory, PrivacySettings };

/** Where the text was on its way to the agent: the prompt it is sent, a file it reads, or a document turned into text. */
export type PrivacySource = "prompt" | "attachment" | "document";

/** What was done for one piece of work: counts by kind, never values. */
export interface PrivacyRecord {
  /** The run (a story key), review, plan or question this is for. */
  key: string;
  firstAt: string;
  lastAt: string;
  /** How many times text was checked on its way to the agent. */
  checks: number;
  /** Items replaced, by kind. */
  masked: Partial<Record<PrivacyCategory, number>>;
  /** Items replaced, by where they were found. */
  bySource: Partial<Record<PrivacySource, number>>;
  /** Short pieces of what the agent received, with the stand-ins in place. At most 6. */
  samples: string[];
  /** Files the guard could not read (pictures, scans, archives) and the agent was handed anyway. */
  unscanned: string[];
  /** Times work was stopped because mode is block. */
  blocked: number;
  /** The tracker has been told this, and what it was told (see features/privacy/report). */
  postedAt?: string;
  postedSignature?: string;
}

/** Work that was stopped because it contained sensitive data and the mode is block. */
export class PrivacyBlocked extends Error {
  constructor(readonly found: Partial<Record<PrivacyCategory, number>>) {
    super(`Stopped before reaching the agent: it contains ${describe(found)}. The data protection mode is block; set privacy.mode to mask in agent.yaml to mask it instead.`);
    this.name = "PrivacyBlocked";
  }
}

export function describe(found: Partial<Record<PrivacyCategory, number>>) {
  const parts = privacyCategories.filter((category) => found[category]).map((category) => `${found[category]} ${categoryLabel[category]}`);
  return parts.join(", ") || "nothing sensitive";
}

const maxSamples = 6;

/**
 * Everything that goes to the agent passes through here: the text is checked, sensitive values are replaced by stand-ins, and what was done is
 * counted per piece of work so the console and Jira can show it. Only counts and a few masked samples are kept, never a value.
 */
export class PrivacyGuard {
  private current: PrivacySettings = { ...defaultPrivacy };
  private dir: string | undefined;
  /** What to do with a file that cannot be checked: hand it to the agent and list it, or leave it out. */
  binaryAttachments: "warn" | "skip" = "warn";

  /** The salt is made once and kept in the state folder, so stand-ins stay the same across restarts and differ between installations. */
  configure(options: { settings?: Partial<PrivacySettings>; stateDir?: string; binaryAttachments?: "warn" | "skip" }) {
    if (options.binaryAttachments) this.binaryAttachments = options.binaryAttachments;
    if (options.stateDir) {
      this.dir = path.join(options.stateDir, "privacy");
      try {
        fs.mkdirSync(this.dir, { recursive: true });
        const file = path.join(this.dir, "salt");
        const salt = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
        if (salt) this.current.salt = salt;
        else {
          this.current.salt = crypto.randomBytes(24).toString("hex");
          fs.writeFileSync(file, this.current.salt, { mode: 0o600 });
        }
      } catch {
        // Without a folder the stand-ins still work, they just differ after a restart.
        if (this.current.salt === "unsalted") this.current.salt = crypto.randomBytes(24).toString("hex");
      }
    }
    if (options.settings) this.current = { ...this.current, ...options.settings, salt: this.current.salt };
  }

  get settings(): PrivacySettings {
    return this.current;
  }

  private file(key: string) {
    return this.dir ? path.join(this.dir, `${crypto.createHash("sha1").update(key).digest("hex").slice(0, 16)}.json`) : undefined;
  }

  get(key: string): PrivacyRecord | null {
    const file = this.file(key);
    try {
      return file ? (JSON.parse(fs.readFileSync(file, "utf8")) as PrivacyRecord) : null;
    } catch {
      return null;
    }
  }

  private save(record: PrivacyRecord) {
    const file = this.file(record.key);
    if (!file) return;
    try {
      fs.writeFileSync(file, JSON.stringify(record));
    } catch {
      // A report that could not be saved never stops the work.
    }
  }

  private touch(key: string, change: (record: PrivacyRecord) => void) {
    const now = new Date().toISOString();
    const record = this.get(key) ?? { key, firstAt: now, lastAt: now, checks: 0, masked: {}, bySource: {}, samples: [], unscanned: [], blocked: 0 };
    change(record);
    record.lastAt = now;
    this.save(record);
    return record;
  }

  /**
   * Checks text on its way to the agent and returns what the agent may see. In block mode, text with sensitive data throws instead. `key` names the
   * piece of work; without it the one the current call is for (from the usage context) is used.
   */
  protect(source: PrivacySource, text: string, key?: string): string {
    const owner = key ?? currentUsageContext().runKey ?? "unattributed";
    const result = maskText(text, this.current);
    const total = totalFound(result.found);
    if (total > 0 && this.current.mode === "block") {
      this.touch(owner, (record) => {
        record.checks += 1;
        record.blocked += 1;
      });
      throw new PrivacyBlocked(result.found);
    }
    this.touch(owner, (record) => {
      record.checks += 1;
      for (const [category, count] of Object.entries(result.found) as Array<[PrivacyCategory, number]>) record.masked[category] = (record.masked[category] ?? 0) + count;
      if (total > 0) record.bySource[source] = (record.bySource[source] ?? 0) + total;
      for (const sample of result.samples) if (record.samples.length < maxSamples && !record.samples.includes(sample)) record.samples.push(sample);
    });
    return result.text;
  }

  /** A file the guard cannot read (a picture, a scan) that the agent is handed anyway. It is listed, so it is never claimed to have been checked. */
  recordUnscanned(key: string | undefined, fileName: string) {
    this.touch(key ?? currentUsageContext().runKey ?? "unattributed", (record) => {
      if (!record.unscanned.includes(fileName) && record.unscanned.length < 40) record.unscanned.push(fileName);
    });
  }

  markPosted(key: string, signature: string) {
    this.touch(key, (record) => {
      record.postedAt = new Date().toISOString();
      record.postedSignature = signature;
    });
  }

  /** Newest first. */
  list(limit = 60): PrivacyRecord[] {
    if (!this.dir) return [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    return names
      .map((name) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(this.dir!, name), "utf8")) as PrivacyRecord;
        } catch {
          return null;
        }
      })
      .filter((record): record is PrivacyRecord => Boolean(record))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
      .slice(0, limit);
  }

  /** The totals over a number of days, for the overview. */
  summary(days = 30) {
    const since = Date.now() - days * 86_400_000;
    const records = this.list(2000).filter((record) => Date.parse(record.lastAt) >= since);
    const masked: Partial<Record<PrivacyCategory, number>> = {};
    for (const record of records) for (const [category, count] of Object.entries(record.masked) as Array<[PrivacyCategory, number]>) masked[category] = (masked[category] ?? 0) + count;
    return {
      days,
      pieces: records.length,
      checks: records.reduce((sum, record) => sum + record.checks, 0),
      masked,
      total: totalFound(masked),
      blocked: records.reduce((sum, record) => sum + record.blocked, 0),
      unscanned: records.reduce((sum, record) => sum + record.unscanned.length, 0),
    };
  }

  /**
   * Runs made-up personal data (none of it real) through the real masker and shows what comes out, so anyone can see the protection working without
   * trusting a claim. The stand-ins are the same ones the agent would get.
   */
  selfTest() {
    // Addresses are put together here so the source holds no real-looking email; example.com would not do, because the masker leaves it alone as test data.
    const at = (name: string, domain: string) => `${name}@${domain}`;
    const cases = [
      { label: "A supplier contact in a story", input: `Ask the supplier contact (${at("maria.gonzalez", "supplier-industrial.io")}, +44 20 7946 0958) to confirm the supplier's VAT: GB123456789.` },
      { label: "A record copied from a bug report", input: `{"firstName":"Tom","lastName":"Becker","email":"${at("t.becker", "northwind-trading.io")}","phone":"+49 30 123456789","dob":"1984-03-12","street1":"12 Baker Street","postalCode":"NW1 6XE"}` },
      { label: "Banking details", input: "Pay to IBAN DE89 3704 0044 0532 0130 00, account number: 12345678, card 4111 1111 1111 1111." },
      { label: "A log line", input: `2026-11-03T10:15:02Z INFO login ok user=${at("jane.doe", "globex-partners.co.uk")} ip=203.0.113.42 token=Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk` },
      { label: "A connection string in a pull request", input: 'const url = "mongodb://admin:Sup3rS3cret!@db.internal:27017/sdm"; // key AKIAIOSFODNN7EXAMPLE' },
      { label: "Nothing sensitive", input: "The supplier risk score is 82 and the relationship status is published." },
      // Shown on purpose: the masker works on the shape of a value and the name of its field, so a person's name inside a sentence is not recognised.
      { label: "Known limit: a name written in a sentence", input: "Ask Maria Gonzalez to call the buyer back tomorrow.", limit: true },
    ];
    return cases.map((item) => {
      const result = maskText(item.input, { ...this.current, mode: "mask" });
      return { label: item.label, input: item.input, output: result.text, found: result.found, total: totalFound(result.found), limit: "limit" in item && item.limit === true };
    });
  }
}

/** The one guard of this server. */
export const privacy = new PrivacyGuard();
