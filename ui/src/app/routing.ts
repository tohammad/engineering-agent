import type { View } from "./hash";
export { hashForView, taskFromHash, viewFromHash } from "./hash";

export interface Started {
  id: string;
  planOnly: boolean;
}

export const startedKey = "engineering-agent-started";

export function readStarted(): Started[] {
  try {
    return JSON.parse(sessionStorage.getItem(startedKey) ?? "[]") as Started[];
  } catch {
    return [];
  }
}

export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
