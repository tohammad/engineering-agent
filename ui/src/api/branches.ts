import { request } from "./client";

export interface RepositoryBranches {
  name: string;
  /** The branch its pull requests go into when none is chosen. */
  base: string;
  branches: string[];
  /** False when origin could not be asked. */
  listed: boolean;
}

export function loadBranches(token: string, application: string) {
  return request<{ repositories: RepositoryBranches[] }>(`/api/branches?app=${encodeURIComponent(application)}`, token);
}
