import assert from "node:assert/strict";
import test from "node:test";
import { browseUrl, createTracker, trackerForApplication } from "../src/connectors/trackers/index.js";
import { adfToText } from "../src/connectors/trackers/jira/adf.js";
import { createFieldValues, issueTypesFromCreateMeta, jiraResourceUrl, mandatoryFieldNames, parentOfSubtask, selectStoryType, selectSubtaskType, valuesForMandatoryFields, valuesForRequiredDates } from "../src/connectors/trackers/jira/client.js";
import { jiraSite } from "./helpers.js";

const settings = { type: "jira" as const, label: "Jira", baseUrl: jiraSite, keyPattern: "[A-Z][A-Z0-9]+-\\d+" };

test("the Jira tracker builds browse links and names its credentials", () => {
  const tracker = createTracker(settings, {});
  assert.equal(tracker.label, "Jira");
  assert.equal(tracker.browseUrl("ACME-41774"), `${jiraSite}/browse/ACME-41774`);
  assert.equal(browseUrl(settings, "{key}"), `${jiraSite}/browse/{key}`);
  assert.deepEqual(tracker.requiredEnv, ["JIRA_EMAIL", "JIRA_API_TOKEN"]);
  assert.deepEqual(createTracker({ ...settings, baseUrl: "" }, {}).requiredEnv, ["JIRA_EMAIL", "JIRA_API_TOKEN", "JIRA_BASE_URL"]);
});

test("an application tracker uses its Jira site and shared credentials when its own are unset", () => {
  const env = { JIRA_EMAIL: "a@example.com", JIRA_API_TOKEN: "token" };
  const shared = createTracker(settings, env);
  const site = "https://jira.example.com";
  const own = trackerForApplication(
    settings,
    { tracker: { baseUrl: site, emailEnv: "JIRA_EMAIL_CLAIMS", tokenEnv: "JIRA_API_TOKEN_CLAIMS" } },
    shared,
    env
  );
  assert.equal(own.browseUrl("CLM-2930"), `${site}/browse/CLM-2930`);
  assert.equal(trackerForApplication(settings, { tracker: { baseUrl: jiraSite } }, shared, env), shared);
  assert.equal(trackerForApplication(settings, undefined, shared, env), shared);
});

test("a sub-task keeps its parent, and a story does not", () => {
  assert.equal(parentOfSubtask({ issuetype: { subtask: true, hierarchyLevel: -1 }, parent: { key: "APP-3643" } }), "APP-3643");
  assert.equal(parentOfSubtask({ issuetype: { hierarchyLevel: -1 }, parent: { key: "APP-3643" } }), "APP-3643");
  assert.equal(parentOfSubtask({ issuetype: { subtask: false, hierarchyLevel: 0 }, parent: { key: "APP-1" } }), undefined);
  assert.equal(parentOfSubtask(undefined), undefined);
});

test("Jira ADF becomes plain text", () => {
  const text = adfToText({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Persist the customer name." }] },
      { type: "paragraph", content: [{ type: "text", text: "Do not call the rates API inside the cache window." }] },
    ],
  });
  assert.match(text, /Persist the customer name/);
  assert.match(text, /cache window/);
});

test("scoped Jira tokens use the Atlassian API gateway", () => {
  assert.equal(
    jiraResourceUrl(jiraSite, "/rest/api/3/issue/ACME-41770", "gateway", "cloud-1"),
    "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue/ACME-41770"
  );
  assert.equal(jiraResourceUrl(`${jiraSite}/`, "/rest/api/3/myself", "site"), `${jiraSite}/rest/api/3/myself`);
});

test("publishing a story uses a standard issue type and skips epics and subtasks", () => {
  const types = [
    { id: "1", name: "Epic", hierarchyLevel: 1 },
    { id: "2", name: "Story", hierarchyLevel: 0 },
    { id: "3", name: "Sub-task", subtask: true, hierarchyLevel: -1 },
  ];
  assert.deepEqual(selectStoryType(types, "Story"), { id: "2", name: "Story" });
  assert.deepEqual(selectStoryType(types, ["User Story", "Story"]).id, "2");
  assert.throws(() => selectStoryType([{ id: "3", name: "Sub-task", subtask: true, hierarchyLevel: -1 }], "Story"), /no issue type matching "Story"/);
});

test("subtask creation uses the project issue type when Sub-task is not valid", () => {
  const types = [
    { id: "10001", name: "Story", subtask: false, hierarchyLevel: 0 },
    { id: "10002", name: "Subtask", subtask: true, hierarchyLevel: -1 },
  ];
  assert.deepEqual(selectSubtaskType(types, "Sub-task"), { id: "10002", name: "Subtask" });
  assert.deepEqual(selectSubtaskType([{ id: "3", name: "Subtask" }], "Sub-task"), { id: "3", name: "Subtask" });
  assert.deepEqual(selectSubtaskType(issueTypesFromCreateMeta({ issueTypes: types }), "Subtask").id, "10002");
  assert.deepEqual(
    selectSubtaskType(
      [
        { id: "1", name: "Technical Task", subtask: true },
        { id: "2", name: "Sub-task", subtask: true },
      ],
      "Sub-task"
    ).id,
    "2"
  );
  assert.deepEqual(
    selectSubtaskType(
      [
        { id: "9", name: "Analysis", subtask: true, hierarchyLevel: -1 },
        { id: "8", name: "子任务", untranslatedName: "Sub-task", subtask: true, hierarchyLevel: -1 },
      ],
      "Sub-task"
    ).id,
    "8"
  );
  assert.throws(() => selectSubtaskType([{ id: "9", name: "Analysis", subtask: true, hierarchyLevel: -1 }], "Sub-task"), /no subtask issue type/);
  assert.deepEqual(
    selectSubtaskType(
      [
        { id: "10567", name: "Analysis", subtask: true, hierarchyLevel: -1 },
        { id: "10582", name: "Coding", subtask: true, hierarchyLevel: -1 },
      ],
      ["Sub-task", "Analysis"]
    ),
    { id: "10567", name: "Analysis" }
  );
  assert.deepEqual(
    createFieldValues(
      [
        { fieldId: "summary", required: true, name: "Summary", schema: { type: "string" } },
        { fieldId: "customfield_10200", required: true, name: "Actual Start Date", schema: { type: "date" } },
        { fieldId: "customfield_10287", required: false, name: "Customer Reference ID", schema: { type: "string" } },
      ],
      "2026-10-04"
    ),
    { customfield_10200: "2026-10-04" }
  );
});

test("a required Actual Start Date is filled before the status transition", () => {
  const fields = {
    customfield_10200: { required: true, name: "Actual Start Date", schema: { type: "date" } },
    summary: { required: false, name: "Summary", schema: { type: "string" } },
  };
  assert.deepEqual(valuesForRequiredDates(fields, {}, "2026-10-04"), { customfield_10200: "2026-10-04" });
  assert.deepEqual(valuesForRequiredDates(fields, { customfield_10200: "2026-09-01" }, "2026-10-04"), { customfield_10200: "2026-09-01" });
});

test("a transition that says fields are mandatory is filled even when they are not on the transition screen", () => {
  const catalog = [
    { id: "customfield_10062", name: "Actual Start Date", schema: { type: "date" } },
    { id: "customfield_10283", name: "Planned Start Date", schema: { type: "date" } },
    { id: "customfield_10284", name: "Planned End Date", schema: { type: "date" } },
    { id: "customfield_10286", name: "Estimation", schema: { type: "number" } },
    { id: "customfield_10287", name: "Customer Reference ID", schema: { type: "string" } },
  ];
  const message = 'Jira 400: {"errorMessages":["Actual Start Date is Mandatory","Planned Start Date is Mandatory","Planned End Date is Mandatory","Estimation Field is Mandatory","Customer Reference ID is Mandatory"],"errors":{}}';
  const names = mandatoryFieldNames(message);
  assert.deepEqual(names, ["Actual Start Date", "Planned Start Date", "Planned End Date", "Estimation Field", "Customer Reference ID"]);
  assert.deepEqual(mandatoryFieldNames("Jira 400: time spent"), []);
  assert.deepEqual(
    valuesForMandatoryFields(
      catalog,
      names,
      { customfield_10284: "2026-12-10" },
      { customfield_10286: 4, customfield_10287: "NA" },
      "2026-12-02"
    ),
    {
      customfield_10062: "2026-12-02",
      customfield_10283: "2026-12-02",
      customfield_10286: 4,
      customfield_10287: "NA",
    }
  );
  assert.deepEqual(valuesForMandatoryFields(catalog, ["Estimation Field", "Customer Reference ID"], {}, {}, "2026-12-02"), {
    customfield_10286: 1,
    customfield_10287: "NA",
  });
});

test("Jira ADF keeps words in code on their line and lists with their bullets, so acceptance criteria survive", async () => {
  const { extractCriteria } = await import("../src/pipeline/evidence/criteria.js");
  const code = (text: string) => ({ type: "text", text, marks: [{ type: "code" }] });
  const text = adfToText({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Acceptance criteria" }] },
      { type: "bulletList", content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "In " }, code("HeaderWideProfile.js"), { type: "text", text: ", the tab is shown first." }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [code("trimToNull('   ')"), { type: "text", text: " returns " }, code("null")] }] },
      ] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Out of scope" }] },
      { type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Anything else" }] }] }] },
      { type: "codeBlock", content: [{ type: "text", text: "npm test" }] },
    ],
  });
  assert.equal(text, "## Acceptance criteria\n- In `HeaderWideProfile.js`, the tab is shown first.\n- `trimToNull('   ')` returns `null`\n## Out of scope\n1. Anything else\n```\nnpm test\n```");
  assert.deepEqual(extractCriteria(text), ["In `HeaderWideProfile.js`, the tab is shown first.", "`trimToNull('   ')` returns `null`"]);
  assert.equal(adfToText(null), "");
  assert.equal(adfToText("plain"), "plain");
  assert.equal(adfToText('{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"from a string"}]}]}'), "from a string");
});
