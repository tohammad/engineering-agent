/** A screen of the product the agent may take a picture of, so a reader of a story sees which screen it changes. */
export interface KnownScreen {
  id: string;
  /** What the screen is called to a person. */
  name: string;
  /** Where it is and what is on it, in a sentence the agent uses to tell whether a story touches it. */
  about: string;
}

/** The screens an application offers. A picture is taken by running one of the application's own test suites with the screen's id. */
export interface ScreenCatalogue {
  /** The name of a suite in integration_testing.suites. It reads CAPTURE_SCREEN (the id) and writes the picture to CAPTURE_OUT. */
  suite: string;
  /** Where the pictures are taken, in words for the comment, such as "the sandbox". */
  environment: string;
  screens: KnownScreen[];
}

const text = (value: unknown) => String(value ?? "").trim();

/** Reads the `screens:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot silently turn pictures off. */
export function normalizeScreens(raw: Record<string, any> | undefined, source = "policy.yaml"): ScreenCatalogue | undefined {
  if (!raw) return undefined;
  const where = `${source} screens`;
  const suite = text(raw.suite);
  if (!suite) throw new Error(`${where} needs suite: the name of the test suite that takes the picture.`);
  const list = Array.isArray(raw.list) ? (raw.list as Array<Record<string, unknown>>) : [];
  if (list.length === 0) throw new Error(`${where} needs list: at least one screen with an id, a name and what it is.`);
  const seen = new Set<string>();
  const screens = list.map((item, index) => {
    const id = text(item?.id).toLowerCase();
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${where}.list[${index}] has an invalid id "${text(item?.id)}". Use lower-case words and dashes, such as supplier-wide-profile.`);
    if (seen.has(id)) throw new Error(`${where}.list lists "${id}" more than once.`);
    seen.add(id);
    return { id, name: text(item.name) || id, about: text(item.about) };
  });
  return { suite, environment: text(raw.environment) || "the test environment", screens };
}
