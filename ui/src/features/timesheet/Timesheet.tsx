import { useEffect, useMemo, useState } from "react";
import { downloadTimesheet, loadTimesheetJob, startTimesheet, type TimesheetJob } from "../../api";
import type { Catalog } from "../../api/catalog";
import { cx } from "../../shared/lib";

type Mark = "holiday" | "leave";

const message = (reason: unknown) => (reason instanceof Error ? reason.message : "The timesheet could not be built.");

function thisMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function monthGrid(month: string) {
  const [year, mon] = month.split("-").map(Number);
  if (!year || !mon) return { lead: 0, days: [] as Array<{ date: string; day: number; weekend: boolean }> };
  const count = new Date(year, mon, 0).getDate();
  const lead = (new Date(year, mon - 1, 1).getDay() + 6) % 7;
  const days = Array.from({ length: count }, (_, index) => {
    const day = index + 1;
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const weekday = new Date(year, mon - 1, day).getDay();
    return { date, day, weekend: weekday === 0 || weekday === 6 };
  });
  return { lead, days };
}

/**
 * Marks holidays and leave on the month, then builds the sheet in the background.
 * The job is listed in All tasks, so this page does not have to stay open.
 */
export function Timesheet({ token, catalog, applicationId: preferred = "", openedJobId = "", onStarted, onOpenTasks }: { token: string; catalog: Catalog; applicationId?: string; openedJobId?: string; onStarted?: () => void; onOpenTasks?: () => void }) {
  const applications = useMemo(() => catalog.applications.filter((app) => app.timesheet), [catalog.applications]);
  const [applicationId, setApplicationId] = useState(applications.find((app) => app.id === preferred)?.id ?? applications[0]?.id ?? "");
  const [month, setMonth] = useState(thisMonth);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [job, setJob] = useState<TimesheetJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (preferred && applications.some((app) => app.id === preferred) && preferred !== applicationId) setApplicationId(preferred);
  }, [preferred, applications, applicationId]);

  useEffect(() => {
    if (!openedJobId) return;
    setJob(null);
    setError("");
    void loadTimesheetJob(token, openedJobId).then((next) => {
      setJob(next);
      setMonth(next.month);
      const restored: Record<string, Mark> = {};
      for (const date of next.holidays) restored[date] = "holiday";
      for (const date of next.leaveDates) restored[date] = "leave";
      setMarks(restored);
    }).catch((reason) => setError(message(reason)));
  }, [openedJobId, token]);

  useEffect(() => {
    if (!job || job.status === "done" || job.status === "failed") return;
    const timer = window.setInterval(() => {
      void loadTimesheetJob(token, job.id).then(setJob).catch((reason) => setError(message(reason)));
    }, 2000);
    return () => window.clearInterval(timer);
  }, [job, token]);

  const grid = useMemo(() => monthGrid(month), [month]);
  const holidays = grid.days.filter((day) => marks[day.date] === "holiday").map((day) => day.date);
  const leaveDates = grid.days.filter((day) => marks[day.date] === "leave").map((day) => day.date);
  const running = job?.status === "queued" || job?.status === "running";
  const result = job?.status === "done" ? job.result : undefined;
  const browse = applications.find((app) => app.id === applicationId)?.browseUrlTemplate;

  function cycle(date: string) {
    setMarks((current) => {
      const next = { ...current };
      if (!next[date]) next[date] = "holiday";
      else if (next[date] === "holiday") next[date] = "leave";
      else delete next[date];
      return next;
    });
  }

  async function generate() {
    setStarting(true);
    setError("");
    try {
      const next = await startTimesheet(token, { application: applicationId, month, holidays, leaveDates });
      setJob(next);
      onStarted?.();
    } catch (reason) {
      setError(message(reason));
    } finally {
      setStarting(false);
    }
  }

  async function download() {
    if (!job?.result) return;
    setDownloading(true);
    setError("");
    try {
      await downloadTimesheet(token, job.id, `Time Sheet_${job.result.monthLabel.replace(" - ", " ")}.xlsx`);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setDownloading(false);
    }
  }

  if (applications.length === 0) {
    return (
      <section>
        <h1 className="text-lg font-semibold">Timesheet</h1>
        <p className="mt-2 text-sm text-muted">No application has a timesheet yet. Add timesheet.yaml in that application's config folder.</p>
      </section>
    );
  }

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">Timesheet</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">Mark public holidays and leave, then generate. It runs in the background and shows under All tasks, so you can leave this page.</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={starting || !month} onClick={() => void generate()}>
          {starting ? "Starting…" : "Generate"}
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="timesheet-app" className="field-label">Application</label>
          <select id="timesheet-app" className="input" value={applicationId} onChange={(event) => setApplicationId(event.target.value)}>
            {applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="timesheet-month" className="field-label">Month</label>
          <input id="timesheet-month" className="input" type="month" value={month} onChange={(event) => { setMonth(event.target.value); setJob(null); }} />
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-line p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3 text-xs text-muted">
          <span>Click a day: holiday, then leave, then clear.</span>
          <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{holidays.length} public holiday{holidays.length === 1 ? "" : "s"}</span>
          <span className="rounded bg-sky-100 px-2 py-0.5 text-sky-900 dark:bg-sky-950 dark:text-sky-200">{leaveDates.length} leave</span>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium uppercase tracking-wide text-muted">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name) => <div key={name} className="py-1">{name}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: grid.lead }, (_, index) => <div key={`pad-${index}`} />)}
          {grid.days.map((day) => {
            const mark = marks[day.date];
            return (
              <button
                key={day.date}
                type="button"
                onClick={() => cycle(day.date)}
                className={cx(
                  "h-10 rounded-lg border text-sm transition",
                  mark === "holiday" ? "border-amber-300 bg-amber-100 font-medium text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" : mark === "leave" ? "border-sky-300 bg-sky-100 font-medium text-sky-950 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100" : day.weekend ? "border-transparent text-muted hover:bg-subtle" : "border-line hover:bg-subtle",
                )}
                aria-pressed={Boolean(mark)}
                aria-label={`${day.date}${mark === "holiday" ? ", public holiday" : mark === "leave" ? ", leave" : ""}`}
              >
                {day.day}
              </button>
            );
          })}
        </div>
      </div>

      {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}

      {job && running ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
          <p><span className="font-medium">{job.status === "queued" ? "Queued" : "Building"}.</span> {job.stage}. You can leave this page.</p>
          {onOpenTasks ? <button type="button" className="btn" onClick={onOpenTasks}>All tasks</button> : null}
        </div>
      ) : null}
      {job?.status === "failed" ? <p className="mt-3 text-sm text-red-600">{job.stage}</p> : null}

      {result ? (
        <div className="mt-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">{result.consultant} · {result.monthLabel} · {result.leaveDays} leave day{result.leaveDays === 1 ? "" : "s"}</p>
            <button type="button" className="btn btn-primary" disabled={downloading} onClick={() => void download()}>
              {downloading ? "Downloading…" : "Download workbook"}
            </button>
          </div>
          {result.missing.length ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950/40">
              <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-100">No time log</h2>
              <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">These are on the sheet because they were closed, and you have not logged time. Log it in Jira, then generate again.</p>
              <ul className="mt-3 space-y-2">
                {result.missing.map((item) => (
                  <li key={item.key} className="text-sm">
                    {browse ? <a className="font-medium text-brand-700 underline-offset-2 hover:underline dark:text-brand-300" href={browse.replace("{key}", item.key)} target="_blank" rel="noreferrer">{item.key}</a> : <span className="font-medium">{item.key}</span>}
                    <span className="text-muted"> · {item.type} · {item.date}</span>
                    <span className="block text-ink">{item.summary}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className="text-sm text-emerald-700 dark:text-emerald-300">Every sub-task and bug on this sheet has a time log.</p>}
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="bg-subtle text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Day</th>
                  <th className="px-3 py-2 font-medium">Hours</th>
                  <th className="px-3 py-2 font-medium">Activity</th>
                </tr>
              </thead>
              <tbody>
                {result.days.map((day) => (
                  <tr key={day.date} className={cx("border-t border-line", day.mark === "holiday" ? "bg-amber-50 dark:bg-amber-950/30" : day.mark === "leave" ? "bg-sky-50 dark:bg-sky-950/30" : day.workingDay && day.hours === null ? "bg-amber-50/60 dark:bg-amber-950/20" : "")}>
                    <td className="whitespace-nowrap px-3 py-2">{day.date}</td>
                    <td className="px-3 py-2">{day.weekday}</td>
                    <td className="px-3 py-2">{day.hours === null ? "" : String(day.hours)}</td>
                    <td className="px-3 py-2">{day.activity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
