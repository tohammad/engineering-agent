import fs from "node:fs";
import yaml from "yaml";

export function lines(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((item) => String(item).trim()).filter(Boolean);
}

export function readYaml(file: string, fallback: any) {
  if (!fs.existsSync(file)) return fallback;
  return yaml.parse(fs.readFileSync(file, "utf8")) ?? fallback;
}

export function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "engineering-agent";
}

export function unique(value: string, index: number, all: string[]) {
  return all.indexOf(value) === index;
}
