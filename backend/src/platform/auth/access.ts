import type { Principal } from "./index.js";

/**
 * Who may see and change which record. A person sees what they own; an administrator sees everything. A record with no owner (it was
 * made before owners were kept, or by a caller with no identity) is for administrators only, so nothing is ever shown by accident.
 *
 * Where one shared identity is all there is (single sign-on off), that identity is an administrator, and so these rules never hide anything.
 */

/** Whether this caller may see a record with this owner. */
export const visibleTo = (principal: Principal, owner?: string | null): boolean =>
  principal.admin || (Boolean(owner) && String(owner).trim().toLowerCase() === principal.id.trim().toLowerCase());

/**
 * The owner to filter a list by: nothing for an administrator (all records), the caller's own id otherwise. A list that cuts to a limit
 * must apply this before the cut, or an administrator's newer records would push a person's own out of the page.
 */
export const ownerFilter = (principal: Principal): string | undefined => (principal.admin ? undefined : principal.id);

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Stops the request unless this caller may see the record. It answers "not found" so a record's existence is not given away. */
export function assertVisible(principal: Principal, owner?: string | null, what = "record"): void {
  if (!visibleTo(principal, owner)) throw refuse(404, `No such ${what}.`);
}

/** Stops the request unless the caller is an administrator. */
export function requireAdmin(principal: Principal): void {
  if (!principal.admin) throw refuse(403, "Only an administrator can do this.");
}

/**
 * The parts of the console that act on the machine the agent runs on, or on settings every person shares. They are for administrators:
 * starting local services and clearing workspaces affect everyone, and the shared privacy, model and intake settings are changed by one person for all.
 * Reading the shared settings stays open, because every page needs them.
 */
export function isAdminOnlyRoute(method: string, pathname: string): boolean {
  if (pathname.startsWith("/api/services") || pathname.startsWith("/api/workspaces")) return true;
  const changes = method !== "GET" && method !== "HEAD";
  return changes && (pathname.startsWith("/api/privacy") || pathname.startsWith("/api/stage-models") || pathname.startsWith("/api/intake"));
}
