import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { Application, Story } from "../../types.js";

type Tracker = Pick<IssueTracker, "getStory"> & Partial<Pick<IssueTracker, "setFields">>;

/**
 * Puts the time now in a date field of a story (Dev Start when work begins, End Date when it finishes) if the application names the field and it
 * is empty. A date a person set is never replaced, except an end date that is earlier than the start (left by an earlier attempt). It is the same whichever way the work was started (a status in the tracker, the console, a
 * schedule), and it never fails the run.
 */
export async function stampDate(input: { app: Application; tracker: Tracker; fillFields: boolean; log: (message: string) => void; now?: () => Date }, story: Pick<Story, "key"> & { local?: boolean }, which: "devStart" | "endDate"): Promise<boolean> {
  const name = input.fillFields ? input.app.policy?.fields?.names[which] : undefined;
  if (!name || story.local || !input.tracker.setFields) return false;
  try {
    const startName = which === "endDate" ? input.app.policy?.fields?.names.devStart : undefined;
    const current = await input.tracker.getStory(story.key, { fieldNames: startName ? [name, startName] : [name] });
    if (current.missingFields?.includes(name)) return false;
    const have = (current.fields?.[name.toLowerCase()] ?? "").trim();
    if (have) {
      // An end date from an earlier attempt, before the start of this one, is stale: the work ended again. Any other date, a person's included, stays.
      const started = startName ? Date.parse((current.fields?.[startName.toLowerCase()] ?? "").trim()) : NaN;
      const stale = which === "endDate" && Number.isFinite(started) && Date.parse(have) < started;
      if (!stale) return false;
    }
    await input.tracker.setFields(story.key, { [name]: (input.now?.() ?? new Date()).toISOString() });
    return true;
  } catch (error) {
    input.log(`could not set ${name} on ${story.key}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
