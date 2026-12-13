import { request, tokenKey } from "./client";

export interface TimesheetDay {
  date: string;
  weekday: string;
  workingDay: boolean;
  mark?: "holiday" | "leave";
  hours: number | null;
  activity: string;
  tickets: string[];
}

export interface TimesheetMissing {
  key: string;
  summary: string;
  type: string;
  date: string;
  reason: string;
}

export interface TimesheetResult {
  consultant: string;
  monthLabel: string;
  leaveDays: number;
  days: TimesheetDay[];
  missing: TimesheetMissing[];
  openDays: string[];
}

export interface TimesheetJob {
  id: string;
  title: string;
  status: "queued" | "running" | "done" | "failed";
  stage: string;
  month: string;
  holidays: string[];
  leaveDates: string[];
  error?: string;
  result?: TimesheetResult;
}

export const startTimesheet = (token: string, body: { application: string; month: string; holidays: string[]; leaveDates: string[] }) =>
  request<TimesheetJob>("/api/timesheet", token, { method: "POST", body: JSON.stringify(body) });

export const loadTimesheetJob = (token: string, id: string) => request<TimesheetJob>(`/api/timesheet?id=${encodeURIComponent(id)}`, token);

/** Downloads the workbook for a finished timesheet job. */
export async function downloadTimesheet(token: string, id: string, filename: string) {
  const response = await fetch(`/api/timesheet.xlsx?id=${encodeURIComponent(id)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (response.status === 401) {
    try { sessionStorage.removeItem(tokenKey); } catch { /* nothing stored */ }
    throw new Error(token ? "The trigger token was not accepted." : "Sign in to continue.");
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
