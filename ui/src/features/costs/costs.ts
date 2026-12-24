import type { Catalog } from "../../api";

export interface CostNote {
  id: string;
  text: string;
}

export interface RunCostContext {
  /** The agent account the run will use. Empty means the default one. */
  accountId?: string;
  reviewLevel?: string;
  reviewAccount?: string;
  deployEnv?: string;
}

/**
 * What this run may cost, from the cost notes the server sends and what the run is set to do. Only tools the server says
 * to warn about are listed, so a run that costs nothing extra shows nothing.
 */
export function runCostNotes(catalog: Catalog, context: RunCostContext = {}): CostNote[] {
  const costs = catalog.costs ?? [];
  const warn = (id: string) => costs.find((item) => item.id === id && item.warn);
  const notes: CostNote[] = [];
  const account = catalog.accounts.find((item) => item.id === (context.accountId || catalog.defaultAccountId));
  const engine = warn(account?.engine === "cursor" ? "cursor" : "claude");
  if (engine) notes.push({ id: engine.id, text: `${engine.label}: ${engine.summary}` });
  if (context.reviewLevel && context.reviewLevel !== "off") {
    notes.push({ id: "review", text: `AI review (${context.reviewLevel}) adds an agent session for each review round, and a second opinion adds another.` });
    const cursor = context.reviewAccount ? warn("cursor") : undefined;
    if (cursor) notes.push({ id: cursor.id, text: `${cursor.label}: ${cursor.summary}` });
  }
  const jenkins = context.deployEnv ? warn("jenkins") : undefined;
  if (jenkins) notes.push({ id: jenkins.id, text: `Deploying to ${context.deployEnv}: ${jenkins.summary}` });
  return notes.filter((note, index, all) => all.findIndex((other) => other.text === note.text) === index);
}

export interface SecurityContext {
  hasNotes: boolean;
  attachments: number;
  /** The run will use the agent in the cloud. */
  cloud: boolean;
  deployEnv?: string;
}

/**
 * What a person should know before they start, about information leaving the machine. The data flow of the agent is
 * stated only when they are giving it something of their own (notes or files) or the code goes to the cloud.
 */
export function runSecurityNotes(catalog: Catalog, context: SecurityContext): CostNote[] {
  const security = catalog.security;
  const notes: CostNote[] = [];
  const flow = security?.dataFlows.find((item) => item.id === "claude") ?? security?.dataFlows.find((item) => item.id === "cursor");
  if ((context.hasNotes || context.attachments > 0) && flow) {
    notes.push({ id: "input", text: `What you type and attach is sent to ${flow.goesTo}. Do not include keys, passwords, tokens, or customer data.` });
  }
  if (context.cloud) notes.push({ id: "cloud", text: "A cloud run works on a copy of your repositories on the provider's servers." });
  if (context.deployEnv && security?.secrets.sensitiveEnvironments.includes(context.deployEnv.toLowerCase())) {
    notes.push({ id: "sensitive-env", text: `${context.deployEnv} is marked as sensitive for this application. Check the approval and what is being deployed.` });
  }
  return notes;
}
