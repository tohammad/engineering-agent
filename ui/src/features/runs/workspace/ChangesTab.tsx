import { ChangedFile, Timeline } from "./timeline";
import { BranchIcon, DiffIcon, FileCodeIcon, FilePlusIcon } from "../../../shared/ui/Icons";

export function ChangesPanel({ timeline }: { timeline: Timeline }) {
  const reported = [...new Set(timeline.reports.flatMap((report) => report.filesChanged))].filter((file) => !timeline.files.some((changed) => changed.path === file || file.endsWith(changed.file)));
  if (!timeline.files.length && !reported.length) {
    return (
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <span className="flex size-11 items-center justify-center rounded-xl bg-violet-50 text-violet-600 ring-1 ring-violet-100 dark:bg-violet-950/40 dark:ring-violet-900"><DiffIcon size={20} /></span>
        <p className="mt-3 text-sm font-semibold">No files changed yet</p>
        <p className="mt-1 max-w-sm text-xs text-muted">Impact analysis only reads code. Files the agent creates or edits during development show up here with their line counts.</p>
      </div>
    );
  }
  const groups = new Map<string, ChangedFile[]>();
  for (const file of timeline.files) groups.set(file.repository || "workspace", [...(groups.get(file.repository || "workspace") ?? []), file]);
  return (
    <div className="space-y-4 p-4">
      {[...groups.entries()].map(([repository, files]) => (
        <section key={repository} className="overflow-hidden rounded-lg border border-line">
          <p className="flex items-center gap-2 border-b border-line bg-subtle/70 px-3 py-2 text-xs font-semibold text-ink">
            <BranchIcon size={12} className="text-faint" />{repository}
            <span className="font-normal text-faint">{files.length} {files.length === 1 ? "file" : "files"}</span>
          </p>
          <ul className="divide-y divide-line">
            {files.map((file) => {
              const total = Math.max(file.added + file.removed, 1);
              return (
                <li key={file.path} className="flex items-center gap-3 px-3 py-2">
                  {file.created ? <FilePlusIcon size={14} className="shrink-0 text-emerald-600" /> : <FileCodeIcon size={14} className="shrink-0 text-violet-600" />}
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    <span className="text-faint">{file.file.includes("/") ? `${file.file.slice(0, file.file.lastIndexOf("/") + 1)}` : ""}</span>
                    <span className="font-medium text-ink">{file.file.split("/").pop()}</span>
                  </span>
                  {file.created ? <span className="chip shrink-0 border-emerald-200 bg-emerald-50 px-1.5 py-0 text-[10px] text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">new</span> : null}
                  <span className="hidden shrink-0 text-[11px] text-faint sm:inline">{file.edits} {file.edits === 1 ? "edit" : "edits"}</span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">+{file.added}</span> <span className="text-red-600 dark:text-red-400">−{file.removed}</span>
                  </span>
                  <span className="hidden h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-line sm:flex" aria-hidden>
                    <span className="bg-emerald-500" style={{ width: `${(file.added / total) * 100}%` }} />
                    <span className="bg-red-500" style={{ width: `${(file.removed / total) * 100}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {reported.length ? (
        <section>
          <p className="section-title mb-1.5">Also reported as changed</p>
          <ul className="space-y-0.5 font-mono text-xs text-muted">{reported.map((file) => <li key={file}>{file}</li>)}</ul>
        </section>
      ) : null}
      <p className="text-[11px] text-faint">Line counts come from the agent's edits; the branch's diff is the source of truth.</p>
    </div>
  );
}
