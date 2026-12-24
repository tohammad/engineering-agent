import { useEffect, useState } from "react";

import { PrivacyRecord, loadPrivacyRun, readToken } from "../../api";
import { ShieldIcon } from "../../shared/ui/Icons";
import { kindName } from "./Privacy";

/** What the data protection did for this run: how many sensitive items were masked before the AI saw them, and what could not be checked. Counts only. */
export function RunProtection({ storyKey, live }: { storyKey: string; live: boolean }) {
  const [record, setRecord] = useState<PrivacyRecord | null | undefined>(undefined);
  useEffect(() => {
    let stop = false;
    const read = () => loadPrivacyRun(readToken(), storyKey).then((value) => !stop && setRecord(value), () => !stop && setRecord(null));
    void read();
    const timer = live ? window.setInterval(() => void read(), 10_000) : undefined;
    return () => {
      stop = true;
      if (timer) window.clearInterval(timer);
    };
  }, [storyKey, live]);
  if (record === undefined) return null;
  const masked = record ? Object.values(record.masked).reduce((sum, count) => sum + (count ?? 0), 0) : 0;
  const kinds = record ? (Object.entries(record.masked).filter(([, count]) => count) as Array<[keyof typeof kindName, number]>) : [];
  return (
    <div>
      <p className="section-title mb-2 flex items-center gap-1.5"><ShieldIcon size={12} /> Data protection</p>
      {!record ? (
        <p className="text-muted">Nothing has been sent to the AI for this task yet.</p>
      ) : (
        <div className="space-y-1.5 rounded-xl border border-line bg-surface p-2.5">
          <p className="font-medium text-ink">{masked ? `${masked} sensitive ${masked === 1 ? "item" : "items"} masked before the AI saw them` : "Nothing sensitive was found in what the AI received"}</p>
          {kinds.length ? <p className="text-muted">{kinds.map(([kind, count]) => `${count} ${kindName[kind].toLowerCase()}`).join(", ")}</p> : null}
          <p className="text-faint">{record.checks} checks{record.blocked ? ` · ${record.blocked} stopped` : ""}</p>
          {record.unscanned.length ? <p className="text-amber-800 dark:text-amber-300">{record.unscanned.length} {record.unscanned.length === 1 ? "file" : "files"} could not be checked: {record.unscanned.slice(0, 3).join(", ")}</p> : null}
          <a href="#privacy" className="inline-block font-medium text-faint hover:text-ink">See how it works</a>
        </div>
      )}
    </div>
  );
}
