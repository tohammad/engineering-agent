/** Monthly timesheet for one application. The console reads it from that application's timesheet.yaml. */
export interface ApplicationTimesheet {
  enabled: boolean;
  /** IANA zone used to decide which calendar day a Jira time belongs to. */
  timezone: string;
  /** Text written on every Monday to Friday, before that day's ticket keys. Empty when this application has none. */
  weekdayActivity: string;
}
