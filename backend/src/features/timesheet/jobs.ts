import { randomUUID } from "node:crypto";
import type { BuiltTimesheet } from "./build.js";

export type TimesheetJobStatus = "queued" | "running" | "done" | "failed";

export interface TimesheetJob {
  id: string;
  applicationId: string;
  month: string;
  title: string;
  owner?: string;
  status: TimesheetJobStatus;
  stage: string;
  createdAt: string;
  finishedAt?: string;
  error?: string;
  holidays: string[];
  leaveDates: string[];
  result?: BuiltTimesheet;
}

const kept = 30;

/** Recent timesheet builds. The queue runs them; this remembers the result so the page and All tasks can open it. */
class TimesheetJobs {
  private readonly jobs: TimesheetJob[] = [];

  create(input: { applicationId: string; month: string; title: string; owner?: string; holidays: string[]; leaveDates: string[] }): TimesheetJob {
    const job: TimesheetJob = {
      id: `timesheet:${randomUUID()}`,
      applicationId: input.applicationId,
      month: input.month,
      title: input.title,
      ...(input.owner ? { owner: input.owner } : {}),
      status: "queued",
      stage: "Waiting to read Jira",
      createdAt: new Date().toISOString(),
      holidays: input.holidays,
      leaveDates: input.leaveDates,
    };
    this.jobs.unshift(job);
    this.jobs.splice(kept);
    return job;
  }

  get(id: string) {
    return this.jobs.find((job) => job.id === id);
  }

  list(limit = 20) {
    return this.jobs.slice(0, limit);
  }

  mark(id: string, status: TimesheetJobStatus, stage: string, extra?: { error?: string; result?: BuiltTimesheet }) {
    const job = this.get(id);
    if (!job || job.status === "done" || job.status === "failed") return;
    job.status = status;
    job.stage = stage;
    if (extra?.error) job.error = extra.error;
    if (extra?.result) job.result = extra.result;
    if (status === "done" || status === "failed") job.finishedAt = new Date().toISOString();
  }
}

export const timesheetJobs = new TimesheetJobs();
