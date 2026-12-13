import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TimesheetIssueRecord } from "../src/connectors/trackers/types.js";
import { buildTimesheet, excelSerial } from "../src/features/timesheet/build.js";
import { timesheetSheetXml, timesheetWorkbook } from "../src/features/timesheet/workbook.js";
import { readApplicationTimesheet } from "../src/platform/config/timesheet.js";

const zone = "Asia/Kolkata";
const lead = "DSM call, code review, dev team internal calls";

function issue(partial: Partial<TimesheetIssueRecord> & Pick<TimesheetIssueRecord, "key">): TimesheetIssueRecord {
  return {
    summary: partial.summary ?? partial.key,
    type: partial.type ?? "Coding",
    bug: partial.bug ?? false,
    child: partial.child ?? true,
    assigneeAccountId: partial.assigneeAccountId ?? "me",
    worklogs: partial.worklogs ?? [],
    ...partial,
  };
}

test("1 October 2026 is the same Excel serial as the October timesheet", () => {
  assert.equal(excelSerial("2026-10-01"), 46296);
  assert.equal(excelSerial("2026-10-30"), 46325);
});

test("a working day starts with the lead line, a weekend does not, and a ticket lands on its time log or its closed date", () => {
  const built = buildTimesheet({
    year: 2026,
    month: 10,
    timeZone: zone,
    weekdayActivity: lead,
    consultant: "Hammad Mustafa",
    accountId: "me",
    issues: [
      issue({
        key: "APP-3551",
        // 20:30 UTC on 1 Oct is 02:00 on 2 Oct in Kolkata, a Friday.
        worklogs: [{ accountId: "me", started: "2026-10-01T20:30:00.000Z", seconds: 3 * 3600 }],
      }),
      issue({
        key: "APP-3533",
        worklogs: [{ accountId: "me", started: "2026-10-02T04:00:00.000+0530", seconds: 5 * 3600 }],
      }),
      issue({
        key: "APP-3846",
        // Closed on Saturday 3 Oct with no time log.
        resolvedAt: "2026-10-03T10:00:00.000+0530",
      }),
      issue({
        key: "APP-9000",
        type: "Bug",
        bug: true,
        child: false,
        resolvedAt: "2026-10-05T08:00:00.000+0530",
      }),
      issue({
        key: "APP-1",
        child: false,
        bug: false,
        type: "Story",
        resolvedAt: "2026-10-05T08:00:00.000+0530",
      }),
    ],
  });

  const friday = built.days.find((day) => day.date === "2026-10-02");
  assert.equal(friday?.weekday, "Friday");
  assert.equal(friday?.workingDay, true);
  assert.equal(friday?.hours, 8);
  assert.equal(friday?.activity, `${lead}, APP-3533, APP-3551`);

  const thursday = built.days.find((day) => day.date === "2026-10-01");
  assert.equal(thursday?.activity, lead);
  assert.equal(thursday?.hours, null);
  assert.ok(built.openDays.includes("2026-10-01"));

  const saturday = built.days.find((day) => day.date === "2026-10-03");
  assert.equal(saturday?.workingDay, false);
  assert.equal(saturday?.activity, "APP-3846");
  assert.equal(saturday?.hours, null);

  const monday = built.days.find((day) => day.date === "2026-10-05");
  assert.equal(monday?.activity, `${lead}, APP-9000`);
  assert.deepEqual(built.missing.map((item) => item.key), ["APP-3846", "APP-9000"]);
  assert.equal(built.missing[0]?.reason, "Closed on 2026-10-03 with no time log.");
  const marked = buildTimesheet({
    year: 2026,
    month: 10,
    timeZone: zone,
    weekdayActivity: lead,
    consultant: "Hammad Mustafa",
    accountId: "me",
    holidays: ["2026-10-19"],
    leaveDates: ["2026-10-20", "2026-10-19"],
    issues: [],
  });
  const holiday = marked.days.find((day) => day.date === "2026-10-19");
  const away = marked.days.find((day) => day.date === "2026-10-20");
  assert.equal(holiday?.activity, "public holiday");
  assert.equal(holiday?.hours, null);
  assert.equal(holiday?.workingDay, false);
  assert.equal(away?.mark, "leave");
  assert.equal(away?.activity, "Leave");
  assert.equal(marked.leaveDays, 1);
  assert.equal(built.days.length, 31);
  assert.equal(built.monthLabel, "Oct - 2026");
  assert.equal(built.sheetName, "Oct26");
});

test("the workbook is a zip in the October layout and names the lead line", () => {
  const built = buildTimesheet({
    year: 2026,
    month: 10,
    timeZone: zone,
    weekdayActivity: lead,
    consultant: "Hammad Mustafa",
    accountId: "me",
    issues: [],
  });
  const xml = timesheetSheetXml({ ...built, leaveDays: 0 });
  assert.match(xml, /Monthly Time Sheet/);
  assert.match(xml, /Name of the Consultant/);
  assert.match(xml, /Hammad Mustafa/);
  assert.match(xml, /Oct - 2026/);
  assert.match(xml, /No\. of days Leave taken/);
  assert.match(xml, new RegExp(lead));
  assert.match(xml, /<v>46296<\/v>/);
  assert.match(xml, /s="14"/);
  assert.match(xml, /s="18"/);
  const styles = fs.readFileSync(new URL("../src/features/timesheet/template/styles.xml", import.meta.url), "utf8");
  assert.match(styles, /Verdana/);
  assert.match(styles, /d\\-mmm\\-yyyy/);

  const file = path.join(os.tmpdir(), `timesheet-${process.pid}.xlsx`);
  fs.writeFileSync(file, timesheetWorkbook({ ...built, leaveDays: 0 }));
  const listing = execFileSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print('\\n'.join(z.namelist())); print(z.read('xl/worksheets/sheet1.xml').decode()[:80])", file], { encoding: "utf8" });
  assert.match(listing, /xl\/worksheets\/sheet1.xml/);
  assert.match(listing, /worksheet/);
  fs.unlinkSync(file);
});

test("timesheet config keeps the lead line and time zone from the application's file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "timesheet-config-"));
  fs.writeFileSync(path.join(dir, "timesheet.yaml"), `enabled: true\ntimezone: Asia/Kolkata\nweekday_activity: ${JSON.stringify(lead)}\n`);
  const config = readApplicationTimesheet(dir);
  assert.equal(config?.enabled, true);
  assert.equal(config?.timezone, "Asia/Kolkata");
  assert.equal(config?.weekdayActivity, lead);
  fs.rmSync(dir, { recursive: true, force: true });
});
