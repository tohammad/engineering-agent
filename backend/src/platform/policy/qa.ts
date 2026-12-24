/**
 * The environments an application's browser tests can be run against from the console, and who the tests sign in as there. They are
 * the installation's to define (policy.yaml), never typed in the console: a test run signs in with a person's saved account, and which
 * hosts that sign-in may go to must not be something a page can change.
 */
export interface QaRole {
  /** The Playwright project that runs for this role, such as customer. Also the start of its variables: CUSTOMER_URL, CUSTOMER_EMAIL, CUSTOMER_PASSWORD. */
  id: string;
  label: string;
  /** Where that role's UI is. */
  url: string;
}

export interface QaEnvironment {
  id: string;
  name: string;
  description: string;
  /** The integration suite whose command, folder and setup are used. Its own addresses and logins are replaced. */
  suite: string;
  /** The API hosts a sign-in may go to. A UI that sends its login anywhere else is stopped before the password leaves the browser. */
  apiHosts: string[];
  /** True for an environment other people use too: its accounts are shared and lock after a few failed sign-ins. */
  shared: boolean;
  roles: QaRole[];
}

export interface QaPolicy {
  environments: QaEnvironment[];
}

const text = (value: unknown) => String(value ?? "").trim();

/** Reads `testing.qa` of policy.yaml. Mistakes are errors, because this decides where passwords may be sent. */
export function normalizeQa(raw: Record<string, any> | undefined, source = "policy.yaml"): QaPolicy {
  const environments: QaEnvironment[] = [];
  const seen = new Set<string>();
  (Array.isArray(raw?.environments) ? raw.environments : []).forEach((item: Record<string, any>, index: number) => {
    const where = `${source} testing.qa.environments[${index}]`;
    const id = text(item?.id).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id)) throw new Error(`${where} has an invalid id "${text(item?.id)}". Use lower-case words and hyphens, such as sandbox.`);
    if (seen.has(id)) throw new Error(`${where} repeats the id "${id}".`);
    seen.add(id);
    const suite = text(item.suite);
    if (!suite) throw new Error(`${where} (${id}) needs suite: the name of the integration suite whose command it runs.`);
    const apiHosts = (Array.isArray(item.api_hosts) ? item.api_hosts : []).map((host: unknown) => text(host).toLowerCase()).filter(Boolean);
    if (apiHosts.length === 0) throw new Error(`${where} (${id}) needs api_hosts: the API hosts a sign-in may go to, such as localhost.`);
    for (const host of apiHosts) if (!/^[a-z0-9.-]+$/.test(host)) throw new Error(`${where} (${id}).api_hosts has "${host}". Give a host name only, without https:// or a path.`);
    const roles: QaRole[] = [];
    (Array.isArray(item.roles) ? item.roles : []).forEach((role: Record<string, unknown>, at: number) => {
      const roleId = text(role?.id).toLowerCase();
      if (!/^[a-z][a-z0-9]{0,20}$/.test(roleId)) throw new Error(`${where}.roles[${at}] has an invalid id "${text(role?.id)}". Use the name of the Playwright project, such as customer.`);
      if (roles.some((existing) => existing.id === roleId)) throw new Error(`${where}.roles repeats "${roleId}".`);
      const url = text(role.url);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`${where}.roles[${at}] (${roleId}) needs url: the address of that UI.`);
      }
      const local = ["localhost", "127.0.0.1"].includes(parsed.hostname);
      if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) throw new Error(`${where}.roles[${at}] (${roleId}).url must start with https:// (http:// is only allowed for localhost).`);
      roles.push({ id: roleId, label: text(role.label) || roleId, url });
    });
    if (roles.length === 0) throw new Error(`${where} (${id}) needs roles: at least one of who the tests sign in as, such as customer.`);
    environments.push({ id, name: text(item.name) || id, description: text(item.description), suite, apiHosts: [...new Set(apiHosts)], shared: item.shared === true, roles });
  });
  return { environments };
}
