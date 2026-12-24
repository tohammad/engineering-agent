import crypto from "node:crypto";

import { compileExtraPatterns, secretPatterns, type ExtraPattern } from "../security/secrets.js";

/** What kind of sensitive data a finding is. The console shows a count per kind, never a value. */
export const privacyCategories = ["email", "phone", "bank-account", "card", "national-id", "tax-id", "person-name", "birth-date", "postal-address", "ip-address", "secret"] as const;
export type PrivacyCategory = (typeof privacyCategories)[number];

export const categoryLabel: Record<PrivacyCategory, string> = {
  email: "email addresses",
  phone: "phone numbers",
  "bank-account": "bank account numbers",
  card: "payment card numbers",
  "national-id": "national ids",
  "tax-id": "tax ids",
  "person-name": "person names",
  "birth-date": "dates of birth",
  "postal-address": "postal addresses",
  "ip-address": "public IP addresses",
  secret: "secrets and credentials",
};

export interface PrivacySettings {
  /** mask: sensitive values are replaced and the work goes on. block: anything with sensitive data is stopped. */
  mode: "mask" | "block";
  /** The kinds that are looked for. */
  categories: PrivacyCategory[];
  /** Addresses at these domains are made-up test data and are left as they are. */
  allowEmailDomains: string[];
  extraPatterns: ExtraPattern[];
  /** Makes the stand-ins differ between installations, so they cannot be matched against a list of known values. Kept only on this machine. */
  salt: string;
}

export interface MaskResult {
  text: string;
  found: Partial<Record<PrivacyCategory, number>>;
  /** A little of the text around some replacements, with the stand-ins in place, to show what the agent saw. At most 3. */
  samples: string[];
}

export const defaultPrivacy: PrivacySettings = {
  mode: "mask",
  categories: [...privacyCategories],
  allowEmailDomains: ["example.com", "example.org", "example.net", "test.com", "test.local", "localhost", "invalid"],
  extraPatterns: [],
  salt: "unsalted",
};

interface Detector {
  id: string;
  category: PrivacyCategory;
  regex: RegExp;
  /** The part to replace and test, from a match. Default: the whole match. */
  value?: (match: RegExpMatchArray) => { text: string; offset: number } | null;
  accept?: (value: string, settings: PrivacySettings) => boolean;
}

/** Valid IBANs only: the check digits must work out, so ordinary codes are left alone. */
function ibanValid(value: string) {
  const text = value.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(text)) return false;
  const rearranged = text.slice(4) + text.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

const privateIp = /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/;
const labelled = (labels: string, body: string) => new RegExp(`\\b(?:${labels})\\b["']?\\s*(?:no\\.?|number|nr|#|id)?\\s*["']?\\s*[:=]\\s*["']?(${body})`, "gi");
const valueOfGroup = (index = 1) => (match: RegExpMatchArray) => {
  const text = match[index];
  if (!text) return null;
  return { text, offset: (match.index ?? 0) + match[0].lastIndexOf(text) };
};

/** The detectors, from the most specific to the most general. A value found by one is not found again by another. */
const detectors: Detector[] = [
  {
    id: "iban",
    category: "bank-account",
    regex: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{1,4}){3,9}\b/g,
    // The match may run on into the next uppercase word, so groups are taken off the end until the check digits work out.
    value: (match) => {
      const groups = match[0].split(" ");
      while (groups.length >= 2) {
        const candidate = groups.join(" ");
        if (ibanValid(candidate)) return { text: candidate, offset: match.index ?? 0 };
        groups.pop();
      }
      return ibanValid(match[0]) ? { text: match[0], offset: match.index ?? 0 } : null;
    },
  },
  { id: "account-number", category: "bank-account", regex: labelled("account|acct|a\\/c|routing|sort[ -]?code|swift|bic|bank[ _-]?account", "[A-Z0-9][A-Z0-9 -]{5,30}"), value: valueOfGroup(), accept: (value) => value.replace(/\D/g, "").length >= 6 },
  { id: "email", category: "email", regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, accept: (value, settings) => !settings.allowEmailDomains.some((domain) => value.toLowerCase().endsWith(`@${domain}`) || value.toLowerCase().endsWith(`.${domain}`)) },
  { id: "phone-intl", category: "phone", regex: /(?<![\w+])\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?!\d)/g, accept: (value) => value.replace(/\D/g, "").length >= 8 && value.replace(/\D/g, "").length <= 15 },
  { id: "phone-us", category: "phone", regex: /(?<![\w.])(?:\(\d{3}\)\s?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?!\d)/g },
  { id: "phone-labelled", category: "phone", regex: labelled("phone|tel|telephone|mobile|cell|fax|contact[ _-]?number", "[+(]?\\d[\\d\\s().-]{6,18}\\d"), value: valueOfGroup() },
  { id: "tax-id", category: "tax-id", regex: labelled("vat|tax[ _-]?id|taxpayer|tin|ein|nin|siren|siret|abn|gstin|gst|nif|cif|steuer[ _-]?nummer", "[A-Z0-9][A-Z0-9 .-]{5,20}"), value: valueOfGroup(), accept: (value) => /\d{4}/.test(value) },
  { id: "birth-date", category: "birth-date", regex: labelled("dob|d\\.o\\.b|date[ _-]?of[ _-]?birth|birth[ _-]?date|birthday", "[0-9A-Za-z][0-9A-Za-z/ .,-]{5,24}"), value: valueOfGroup(), accept: (value) => /\d/.test(value) },
  { id: "person-name", category: "person-name", regex: /\b(?:first[_ -]?name|last[_ -]?name|full[_ -]?name|given[_ -]?name|family[_ -]?name|sur[_ -]?name|contact[_ -]?name|contact[_ -]?person|user[_ -]?name|display[_ -]?name|invitee[_ -]?name|owner[_ -]?name|created[_ -]?by[_ -]?user[_ -]?(?:first|last)[_ -]?name)\b["']?\s*[:=]\s*["']([^"'\n]{2,80})["']/gi, value: valueOfGroup(), accept: (value) => !/^\[.*#[0-9a-f]+\]$/.test(value) && /\p{L}{2}/u.test(value) },
  { id: "person-name-plain", category: "person-name", regex: /^\s*(?:first[_ -]?name|last[_ -]?name|full[_ -]?name|contact[_ -]?name|contact[_ -]?person)\s*[:=]\s*([\p{L}][\p{L}'. -]{1,60})\s*$/gimu, value: valueOfGroup(), accept: (value) => !/^\[.*#[0-9a-f]+\]$/.test(value) },
  { id: "postal-address", category: "postal-address", regex: /\b(?:street[ _-]?[12]?|address[ _-]?line[ _-]?[12]?|address[12]|postal[ _-]?code|post[ _-]?code|zip[ _-]?code|zip)\b["']?\s*[:=]\s*["']([^"'\n]{3,80})["']/gi, value: valueOfGroup(), accept: (value) => !/^\[.*#[0-9a-f]+\]$/.test(value) },
  {
    id: "ip-address",
    category: "ip-address",
    regex: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g,
    accept: (value) => !privateIp.test(value),
  },
];

const secretKindCategory = (kind: string): PrivacyCategory => (kind === "card-number" ? "card" : kind === "us-ssn" ? "national-id" : "secret");

/** A stable stand-in for a value: the same value is the same stand-in everywhere, so the agent can still tell "the same address twice", but nothing can be read back from it. */
function standIn(category: PrivacyCategory, value: string, salt: string) {
  const digest = crypto.createHmac("sha256", salt).update(`${category}:${value.trim().toLowerCase()}`).digest("hex").slice(0, 4);
  return `[${category.toUpperCase().replace(/-/g, "_")}#${digest}]`;
}

/**
 * Replaces everything in the text that looks like personal or secret data with a stand-in, and counts what it replaced by kind. It looks at the
 * shape of a value and the name next to it, not at meaning, so it can miss what has neither (a name in a sentence, a person in a picture). The
 * console says so. The text is never kept: only counts, and a few short samples with the stand-ins in place.
 */
export function maskText(text: string, settings: PrivacySettings = defaultPrivacy): MaskResult {
  if (!text) return { text, found: {}, samples: [] };
  const enabled = new Set(settings.categories);
  const found: Partial<Record<PrivacyCategory, number>> = {};
  const spans: Array<{ from: number; to: number; category: PrivacyCategory; value: string }> = [];
  const free = (from: number, to: number) => !spans.some((span) => from < span.to && to > span.from);
  const take = (from: number, to: number, category: PrivacyCategory, value: string) => {
    if (!enabled.has(category) || !free(from, to)) return;
    spans.push({ from, to, category, value });
  };

  // Secrets first: they are the most specific and the most harmful.
  for (const pattern of [...secretPatterns, ...compileExtraPatterns(settings.extraPatterns)]) {
    const category = pattern.kind.startsWith("custom-") ? "secret" : secretKindCategory(pattern.kind);
    for (const match of text.matchAll(pattern.regex)) {
      const value = pattern.value ? pattern.value(match) : match[0];
      if (pattern.accept && !pattern.accept(value)) continue;
      const at = pattern.value ? (match.index ?? 0) + match[0].lastIndexOf(value) : (match.index ?? 0);
      take(at, at + value.length, category, value);
    }
  }
  for (const detector of detectors) {
    for (const match of text.matchAll(detector.regex)) {
      const part = detector.value ? detector.value(match) : { text: match[0], offset: match.index ?? 0 };
      if (!part) continue;
      if (detector.accept && !detector.accept(part.text, settings)) continue;
      take(part.offset, part.offset + part.text.length, detector.category, part.text);
    }
  }
  if (spans.length === 0) return { text, found, samples: [] };
  spans.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  const samples: string[] = [];
  for (const span of spans) {
    out += text.slice(at, span.from);
    const replacement = standIn(span.category, span.value, settings.salt);
    out += replacement;
    at = span.to;
    found[span.category] = (found[span.category] ?? 0) + 1;
  }
  out += text.slice(at);
  // Samples come from the finished text, so the original value is never in them.
  const marker = /\[[A-Z_]+#[0-9a-f]{4}\]/g;
  for (const match of out.matchAll(marker)) {
    if (samples.length >= 3) break;
    const from = Math.max(0, (match.index ?? 0) - 40);
    samples.push(out.slice(from, (match.index ?? 0) + match[0].length + 40).replace(/\s+/g, " ").trim());
  }
  return { text: out, found, samples };
}

export const totalFound = (found: Partial<Record<PrivacyCategory, number>>) => Object.values(found).reduce((sum, count) => sum + (count ?? 0), 0);
