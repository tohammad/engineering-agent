import { Story } from "../../types.js";

/** One run as it should look on its story, independent of how a tracker draws it. */
export interface LiveView {
  state: "running" | "waiting" | "paused" | "completed" | "failed";
  title: string;
  stages: Array<{ label: string; status: "done" | "running" | "waiting" | "failed" | "pending"; detail?: string }>;
  /** What the agent is doing right now. */
  activity?: string;
  facts: Array<{ label: string; text: string; url?: string }>;
  /** Why the run is waiting or failed. */
  note?: string;
  updatedAt: string;
}

/** What a created issue may also carry: a parent (such as its epic), labels, and a description written in markdown. */
export interface CreateIssueOptions {
  parentKey?: string;
  labels?: string[];
  markdown?: boolean;
  /** Create an epic, which the story types the tracker offers for a published story leave out. */
  epic?: boolean;
}

/** An issue under an epic, or under one of the epic's issues. */
export interface EpicChild {
  key: string;
  summary: string;
  status: string;
  type: string;
  /** The epic for a story, bug or test; the story for a sub-task. */
  parentKey: string;
  labels: string[];
}

/** One issue under an epic with what a roadmap needs: its state, dates, and what blocks it. */
export interface RoadmapIssue {
  key: string;
  summary: string;
  type: string;
  status: string;
  /** The tracker's own grouping of the status: new (not started), indeterminate (in progress) or done. */
  statusCategory: "new" | "indeterminate" | "done";
  /** The epic for a story, bug or task; the story for a sub-task. */
  parentKey: string;
  labels: string[];
  created: string;
  /** When it was first moved to a status that is in progress. */
  startedAt?: string;
  /** When it was resolved, or first moved to a done status. */
  doneAt?: string;
  /** Issues that block this one (from "is blocked by" links). */
  blockedBy: string[];
}

/** What the orchestrator needs from an issue tracker. Add a tracker by implementing this and registering it in trackers/index.ts. */
export interface IssueTracker {
  type: string;
  /** Display name, such as Jira. */
  label: string;
  /** Environment variables the tracker cannot work without. */
  requiredEnv: string[];
  browseUrl(key: string): string;
  /** fieldNames are custom fields to read by their display name, such as "Target branch". */
  getStory(key: string, options?: { fieldNames?: string[] }): Promise<Story>;
  /** Creates a story (or the tracker's equivalent) in a project. Used when a written story is published. */
  createIssue(projectKey: string, summary: string, description: string, issueType: string | string[], options?: CreateIssueOptions): Promise<{ key: string }>;
  /** Replaces the description under the block the agent keeps at its top (the block with this marker) and leaves the block as it is. */
  replaceDescriptionBelowBlock?(key: string, markdown: string, marker: string): Promise<void>;
  /** Gives an issue to the account the tracker is signed in with. Issues the agent creates are assigned this way, so none is left unassigned. */
  assignToMe?(key: string): Promise<void>;
  /** Open epics in a project, newest change first, optionally those whose summary matches the text. */
  findEpics?(projectKey: string, text?: string, limit?: number): Promise<Array<{ key: string; summary: string; status: string }>>;
  /** Puts an issue under a parent, such as a Test under the epic of its story. */
  setParent?(key: string, parentKey: string): Promise<void>;
  /** Everything under an epic with dates and blocking links, for drawing its roadmap. */
  listRoadmap?(epicKey: string): Promise<RoadmapIssue[]>;
  /**
   * Puts a block written in markdown at the top of an issue's description, or replaces the one made before (the one whose text contains the marker).
   * Everything else in the description is left exactly as it was. Returns false when nothing needed changing.
   */
  upsertDescriptionBlock?(key: string, markdown: string, marker: string): Promise<boolean>;
  /** When each of these issues was created, as ISO times, by key. A key the tracker does not know is left out. */
  createdDates?(keys: string[]): Promise<Record<string, string>>;
  /** Keys of the epics in these projects that have a story, bug or task in progress under them. */
  epicsWithActiveWork?(projectKeys: string[]): Promise<string[]>;
  /** Creates a comment written in markdown, or edits the one with this id. Returns its id. Editing does not notify watchers. */
  upsertRichComment?(key: string, markdown: string, commentId?: string): Promise<string>;
  /** The account the token belongs to: who a comment or a change will appear to come from. */
  currentUser?(): Promise<{ id: string; name: string }>;
  /** The id of this person's or this agent's comment on the issue that contains the marker text, newest first, or undefined. */
  findComment?(key: string, marker: string): Promise<string | undefined>;
  /** Everything under an epic: its stories, bugs and tests, and their sub-tasks. */
  listChildren?(epicKey: string): Promise<EpicChild[]>;
  createSubtask(parentKey: string, summary: string, description: string, issueType: string | string[]): Promise<{ key: string }>;
  updateDescription(key: string, text: string): Promise<void>;
  addComment(key: string, text: string): Promise<void>;
  transitionTo(key: string, statusName: string): Promise<void>;
  /** Records time spent on an issue. Some workflows refuse to close an issue without it. */
  /** Posts a comment written in markdown, shown with headings, lists and code. */
  addRichComment?(key: string, markdown: string): Promise<void>;
  /** Attaches a file to an issue. */
  addAttachment?(key: string, name: string, data: Buffer, mimeType?: string): Promise<void>;
  /** The bytes of a file attached to an issue. */
  downloadAttachment?(id: string): Promise<Buffer>;
  addWorklog?(key: string, seconds: number, comment: string): Promise<void>;
  /** The issue's current status name. */
  getStatus(key: string): Promise<string>;
  /** Issues in these projects that are in this status, oldest first. Used to find stories waiting for the agent. */
  findByStatus(projectKeys: string[], statusName: string, limit?: number): Promise<Array<{ key: string; status: string }>>;
  /**
   * Sets custom fields by display name, such as "AI Readiness". A name the issue has no field for is returned and not
   * written, so a missing field never fails the run. Text, number, and select fields are filled the way each expects.
   */
  setFields?(key: string, values: Record<string, string | number | string[]>): Promise<{ skipped: string[] }>;
  /** The names a select, version or component field accepts on this issue. Empty when the field is not on it. */
  fieldOptions?(key: string, fieldName: string): Promise<string[]>;
  /** Links two issues. The inward issue gets the link type's outward label, so ("Test", test, story) reads "test tests story". */
  linkIssues?(linkType: string, inwardKey: string, outwardKey: string): Promise<void>;
  /** Creates the run's live comment, or edits the one it made before. Returns its id. Editing does not notify watchers. */
  upsertProgress?(key: string, view: LiveView, commentId?: string): Promise<string>;
  /**
   * Stories, bugs and tasks in these projects (not epics or sub-tasks) matching what a person typed: an issue key, a number, or
   * words of the summary. Nothing typed is trusted: only letters and digits reach the search. Newest change first.
   */
  searchIssues?(projectKeys: string[], text: string, limit?: number): Promise<Array<{ key: string; summary: string; status: string; issueType: string }>>;
  /** Open issues in these projects that carry this label, oldest first. Used to find stories asked to be refined. */
  findByLabel?(projectKeys: string[], label: string, limit?: number): Promise<Array<{ key: string; status: string }>>;
  /** Open epics in these projects with a comment that contains this phrase, newest first. Used to find an epic someone asked to create stories for. */
  findByComment?(projectKeys: string[], phrase: string, limit?: number, options?: { anyType?: boolean; includeDone?: boolean; days?: number }): Promise<Array<{ key: string; status: string }>>;
  /** Replaces an issue's title and description. The description is markdown, shown with headings and lists. */
  rewriteIssue?(key: string, text: { summary: string; markdown: string }): Promise<void>;
  /** Puts a label on an issue. Other labels are left alone. */
  addLabel?(key: string, label: string): Promise<void>;
  /** Takes a label off an issue. Other labels are left alone. */
  removeLabel?(key: string, label: string): Promise<void>;
  /** Issues in these projects whose text matches the words of a summary, other than excludeKey. Used to spot duplicates when grooming. */
  findSimilar?(projectKeys: string[], summary: string, excludeKey: string, limit?: number): Promise<Array<{ key: string; summary: string; status: string }>>;
  /**
   * Sub-tasks and bugs for a monthly timesheet: those assigned to the signed-in person and closed in the range,
   * and those they logged time on in the range. Worklogs of other people are included so the caller can ignore them.
   */
  loadTimesheet?(input: { projectKeys: string[]; from: string; until: string }): Promise<TimesheetLoad>;
}

/** One time log on an issue, as the tracker stored it. */
export interface TimesheetWorklog {
  accountId: string;
  started: string;
  seconds: number;
}

/** A sub-task or bug the timesheet may place on a day. */
export interface TimesheetIssueRecord {
  key: string;
  summary: string;
  type: string;
  bug: boolean;
  /** A child of another issue, including this project's own child types. */
  child: boolean;
  assigneeAccountId: string;
  resolvedAt?: string;
  worklogs: TimesheetWorklog[];
}

/** What the signed-in person logged, and the issues a month's timesheet is chosen from. */
export interface TimesheetLoad {
  accountId: string;
  displayName: string;
  issues: TimesheetIssueRecord[];
  /** True when the search stopped at its limit, so the month may be incomplete. */
  truncated: boolean;
}
