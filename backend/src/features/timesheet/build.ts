import type { TimesheetIssueRecord } from "../../connectors/trackers/types.js";

export interface TimesheetDay {
  /** Calendar day, YYYY-MM-DD, in the application's time zone. */
  date: string;
  weekday: string;
  /** Monday to Friday that is not a public holiday or leave. Saturday and Sunday stay blank unless a ticket lands on them. */
  workingDay: boolean;
  /** Set when this day was marked as a public holiday or as leave. */
  mark?: "holiday" | "leave";
  /** Hours from this person's time logs that day. Null when none were logged. */
  hours: number | null;
  activity: string;
  tickets: string[];
}

export interface MissingTime {
  key: string;
  summary: string;
  type: string;
  /** The day the ticket was placed on the sheet. */
  date: string;
  reason: string;
}

export interface BuiltTimesheet {
  /** Days marked as leave. Written on the sheet as "No. of days Leave taken". */
  leaveDays: number;
  consultant: string;
  monthLabel: string;
  sheetName: string;
  days: TimesheetDay[];
  /** Sub-tasks and bugs on the sheet that have no time log in the month. */
  missing: MissingTime[];
  /** Working days whose hours cell is empty. */
  openDays: string[];
}

/** The calendar day of an instant in a time zone, as YYYY-MM-DD. */
export function calendarDay(iso: string, timeZone: string): string | undefined {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return undefined;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = `${value("year")}-${value("month")}-${value("day")}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;
}

export function weekdayName(date: string, timeZone: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const instant = new Date(Date.UTC(year, month - 1, day, 12, 0));
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(instant);
}

export function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Excel's 1900 date system. 1 October 2026 is 46296, the same serial as the October template. */
export function excelSerial(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000);
}

function monthNames(year: number, month: number) {
  const instant = new Date(Date.UTC(year, month - 1, 1, 12, 0));
  const short = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(instant);
  return { label: `${short} - ${year}`, sheet: `${short}${String(year).slice(2)}`.slice(0, 31) };
}

function hoursOf(seconds: number): number | null {
  if (seconds <= 0) return null;
  const hours = Math.round((seconds / 3600) * 10) / 10;
  return hours > 0 ? hours : 0.1;
}

function compareKeys(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}

/**
 * One row per day of the month.
 * A ticket is written on a day when this person logged time that day, or when a sub-task or bug assigned to them was closed that day.
 * Every Monday to Friday starts with weekdayActivity, whether or not a ticket landed on it.
 */
export function buildTimesheet(input: {
  year: number;
  month: number;
  timeZone: string;
  weekdayActivity: string;
  consultant: string;
  accountId: string;
  /** YYYY-MM-DD days in this month marked as a public holiday. */
  holidays?: string[];
  /** YYYY-MM-DD days in this month marked as leave. */
  leaveDates?: string[];
  issues: TimesheetIssueRecord[];
}): BuiltTimesheet {
  const count = daysInMonth(input.year, input.month);
  const prefix = `${input.year}-${String(input.month).padStart(2, "0")}-`;
  const inMonth = (date: string | undefined): date is string => Boolean(date && date.startsWith(prefix) && Number(date.slice(8)) >= 1 && Number(date.slice(8)) <= count);
  const names = monthNames(input.year, input.month);
  const holidays = new Set((input.holidays ?? []).filter(inMonth));
  const leave = new Set((input.leaveDates ?? []).filter((date) => inMonth(date) && !holidays.has(date)));
  const byDay = new Map<string, Set<string>>();
  const missing: MissingTime[] = [];

  for (let day = 1; day <= count; day += 1) byDay.set(`${prefix}${String(day).padStart(2, "0")}`, new Set());

  for (const issue of input.issues) {
    if (!issue.child && !issue.bug) continue;
    const mine = issue.worklogs.filter((entry) => entry.accountId === input.accountId && entry.seconds > 0);
    const loggedDays = new Set<string>();
    for (const entry of mine) {
      const date = calendarDay(entry.started, input.timeZone);
      if (inMonth(date)) loggedDays.add(date);
    }
    const closed = issue.assigneeAccountId === input.accountId ? calendarDay(issue.resolvedAt ?? "", input.timeZone) : undefined;
    const days = new Set(loggedDays);
    if (inMonth(closed)) days.add(closed);
    if (days.size === 0) continue;
    for (const date of days) byDay.get(date)?.add(issue.key);
    if (loggedDays.size === 0) {
      const date = inMonth(closed) ? closed : [...days][0];
      missing.push({
        key: issue.key,
        summary: issue.summary,
        type: issue.type,
        date,
        reason: inMonth(closed) ? `Closed on ${closed} with no time log.` : "On the sheet with no time log.",
      });
    }
  }

  const days: TimesheetDay[] = [];
  for (let day = 1; day <= count; day += 1) {
    const date = `${prefix}${String(day).padStart(2, "0")}`;
    const weekday = weekdayName(date, input.timeZone);
    const mark = holidays.has(date) ? "holiday" as const : leave.has(date) ? "leave" as const : undefined;
    const workingDay = !mark && weekday !== "Saturday" && weekday !== "Sunday";
    const tickets = [...(byDay.get(date) ?? [])].sort(compareKeys);
    const seconds = input.issues.reduce((total, issue) => {
      if (!tickets.includes(issue.key)) return total;
      return total + issue.worklogs.filter((entry) => entry.accountId === input.accountId && calendarDay(entry.started, input.timeZone) === date).reduce((sum, entry) => sum + entry.seconds, 0);
    }, 0);
    const parts: string[] = [];
    if (mark === "holiday") parts.push("public holiday");
    else if (mark === "leave") parts.push("Leave");
    else if (workingDay && input.weekdayActivity) parts.push(input.weekdayActivity);
    if (tickets.length) parts.push(tickets.join(", "));
    days.push({ date, weekday, workingDay, ...(mark ? { mark } : {}), hours: mark ? null : hoursOf(seconds), activity: parts.join(", "), tickets });
  }

  missing.sort((a, b) => a.date.localeCompare(b.date) || compareKeys(a.key, b.key));
  return {
    leaveDays: leave.size,
    consultant: input.consultant.trim() || "Consultant",
    monthLabel: names.label,
    sheetName: names.sheet,
    days,
    missing,
    openDays: days.filter((day) => day.workingDay && day.hours === null).map((day) => day.date),
  };
}
