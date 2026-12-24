import type http from "node:http";
import { trackerForApplication } from "../../../connectors/trackers/index.js";
import { buildTimesheet, daysInMonth, type BuiltTimesheet } from "../../../features/timesheet/build.js";
import { timesheetJobs, type TimesheetJob } from "../../../features/timesheet/jobs.js";
import { timesheetWorkbook } from "../../../features/timesheet/workbook.js";
import { applicationById } from "../../../platform/config/application.js";
import { agentQueue } from "../../../platform/work/queue.js";
import type { ServerContext } from "./context.js";

/**
 * A timesheet is built in the background, so the page is free at once and the job shows in All tasks.
 * GET /api/timesheet?id= reads that job. POST /api/timesheet starts one. GET /api/timesheet.xlsx?id= downloads it when it is done.
 */
export async function timesheetRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/timesheet")) return false;
  const { config, runtime, send } = ctx;
  const preview = url.pathname === "/api/timesheet";
  const download = url.pathname === "/api/timesheet.xlsx";
  if (!preview && !download) return false;

  try {
    if (request.method === "GET" && preview && url.searchParams.get("id")) {
      const job = timesheetJobs.get(url.searchParams.get("id") ?? "");
      if (!job) return send(response, 404, { error: "That timesheet is no longer here. Generate it again." }), true;
      return send(response, 200, jobView(job)), true;
    }
    if (request.method === "GET" && download) {
      const job = timesheetJobs.get(url.searchParams.get("id") ?? "");
      if (!job?.result) return send(response, job ? 409 : 404, { error: job ? "The timesheet is not ready yet." : "That timesheet is no longer here. Generate it again." }), true;
      const bytes = timesheetWorkbook(job.result);
      const filename = `Time Sheet_${job.result.monthLabel.replace(" - ", " ")}.xlsx`;
      response.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      });
      response.end(bytes);
      return true;
    }
    if (request.method !== "POST" || !preview) return false;

    const body = await ctx.readBody(request);
    const app = applicationById(config.applications, String(body.application ?? ""));
    if (!app.timesheet?.enabled) return send(response, 400, { error: `${app.name} has no timesheet. Add timesheet.yaml in its config folder.` }), true;
    const month = parseMonth(String(body.month ?? ""));
    const holidays = datesIn(body.holidays, month, "public holiday");
    const leaveDates = datesIn(body.leaveDates, month, "leave").filter((date) => !holidays.includes(date));
    const tracker = trackerForApplication(config.tracker, app, runtime.tracker);
    const load = tracker.loadTimesheet?.bind(tracker);
    if (!load) return send(response, 400, { error: "This tracker cannot build a timesheet." }), true;

    const names = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(month.year, month.month - 1, 1)));
    const owner = ctx.principalOf(request).id;
    const job = timesheetJobs.create({ applicationId: app.id, month: month.text, title: `Timesheet ${names} ${month.year}`, owner, holidays, leaveDates });
    void agentQueue.run({ id: job.id, kind: "timesheet", title: job.title, owner }, async () => {
      timesheetJobs.mark(job.id, "running", "Reading your Jira time logs");
      const loaded = await load({ projectKeys: app.projects, from: month.from, until: month.until });
      timesheetJobs.mark(job.id, "running", "Writing the sheet");
      const built = buildTimesheet({
        year: month.year,
        month: month.month,
        timeZone: app.timesheet!.timezone,
        weekdayActivity: app.timesheet!.weekdayActivity,
        consultant: loaded.displayName,
        accountId: loaded.accountId,
        holidays,
        leaveDates,
        issues: loaded.issues,
      });
      timesheetJobs.mark(job.id, "done", built.missing.length ? `${built.missing.length} without a time log` : "Ready to download", { result: built });
    }).catch((error: unknown) => {
      timesheetJobs.mark(job.id, "failed", error instanceof Error ? error.message : "The timesheet could not be built.");
    });
    send(response, 202, jobView(job));
  } catch (error) {
    send(response, ctx.failureStatus(error), { error: error instanceof Error ? error.message : String(error) });
  }
  return true;
}

function jobView(job: TimesheetJob) {
  const current = timesheetJobs.get(job.id) ?? job;
  return {
    id: current.id,
    title: current.title,
    status: current.status,
    stage: current.stage,
    month: current.month,
    holidays: current.holidays,
    leaveDates: current.leaveDates,
    ...(current.error ? { error: current.error } : {}),
    ...(current.result ? { result: previewOf(current.result) } : {}),
  };
}

function previewOf(built: BuiltTimesheet) {
  return {
    consultant: built.consultant,
    monthLabel: built.monthLabel,
    leaveDays: built.leaveDays,
    days: built.days,
    missing: built.missing,
    openDays: built.openDays,
  };
}

function parseMonth(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  if (!match || month < 1 || month > 12 || year < 2000 || year > 2100) throw new Error("Choose a month as YYYY-MM.");
  const last = daysInMonth(year, month);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const pad = (n: number) => String(n).padStart(2, "0");
  return { text: value, year, month, last, from: `${year}-${pad(month)}-01`, until: `${nextYear}-${pad(nextMonth)}-01` };
}

function datesIn(value: unknown, month: { text: string; last: number }, label: string) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} dates must be a list of days.`);
  const dates = [...new Set(value.map((item) => String(item)))];
  for (const date of dates) {
    if (!date.startsWith(`${month.text}-`) || Number(date.slice(8)) < 1 || Number(date.slice(8)) > month.last) {
      throw new Error(`${date} is not a day in ${month.text}.`);
    }
  }
  return dates.sort();
}
