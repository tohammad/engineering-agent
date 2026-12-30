import { DeliveryDraft, TaggedFile } from "../../../api";
import { DraftAttachment } from "./context-types";

export interface Draft {
  /** implement an existing issue, or write a new story first. */
  intent: "implement" | "write";
  applicationId: string;
  requirement: string;
  publish: boolean;
  /** After the story is written, continue into the selected workflow. */
  implementAfter: boolean;
  /** Draft id of a story already written on this machine. */
  fromStory: string;
  stories: string;
  context: string;
  only: string;
  pr: string;
  /** sequence starts several stories as one request. stack builds them strictly one after another, each on the one before. parallel starts each on its own. */
  order: "sequence" | "stack" | "parallel";
  /** Tracker tool id, or "off". Empty until an application is chosen. */
  tracker: string;
  /** Source control tool id, such as bitbucket or codecommit. */
  scm: string;
  /** Database tool id, or "off". */
  database: string;
  branch: string;
  base: string;
  /** The branch the work is cut from, when it is not the base. */
  startFrom: string;
  account: string;
  runtime: string;
  approve: boolean;
  planOnly: boolean;
  updateStatus: boolean;
  skipSubtasks: boolean;
  /** Ignore the saved run and redo every stage. */
  fresh: boolean;
  notes: string;
  attachments: DraftAttachment[];
  files: TaggedFile[];
  /** Review, merge, and deploy after the pull request. */
  delivery: DeliveryDraft;
  /** Steps and sub-tasks ticked or unticked against the workflow mode, by their --with/--skip names. Empty: the mode's own. */
  steps: Record<string, boolean>;
}

export const emptyDelivery: DeliveryDraft = { review: "off", reviewAccount: "", merge: "off", mergeStrategy: "", deployEnv: "", deployOrder: "after_merge", deployRef: "branch" };

export const emptyDraft: Draft = {
  intent: "implement",
  applicationId: "",
  requirement: "",
  publish: false,
  implementAfter: false,
  fromStory: "",
  stories: "",
  context: "",
  only: "full",
  pr: "separate",
  order: "sequence",
  tracker: "",
  scm: "",
  database: "",
  branch: "",
  base: "",
  startFrom: "",
  account: "",
  runtime: "auto",
  approve: false,
  planOnly: false,
  updateStatus: false,
  skipSubtasks: false,
  fresh: false,
  notes: "",
  attachments: [],
  files: [],
  delivery: emptyDelivery,
  steps: {},
};

/** The request body for preview and start: uploaded attachments by id, tagged files as repository/path. */
export function draftBody({ steps = {}, ...draft }: Draft) {
  return {
    ...draft,
    with: Object.keys(steps).filter((name) => steps[name]),
    skip: Object.keys(steps).filter((name) => !steps[name]),
    implement: draft.intent === "write" && draft.implementAfter,
    publish: draft.publish && (draft.intent === "write" || Boolean(draft.fromStory)),
    fromStory: draft.intent === "write" ? "" : draft.fromStory,
    requirement: draft.intent === "write" ? draft.requirement.trim() : "",
    order: draft.pr === "one" ? "sequence" : draft.order,
    notes: draft.notes.trim(),
    attachments: draft.attachments.filter((item) => item.status === "ready" && item.id).map((item) => item.id!),
    files: draft.files.map((file) => `${file.repository}/${file.path}`),
  };
}
