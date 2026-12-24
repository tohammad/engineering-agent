import assert from "node:assert/strict";
import test from "node:test";

import { diffJson, isEmptyValue } from "../../ui/src/shared/jsonDiff.js";

test("fields that are the same are not listed, and nothing differs for equal values", () => {
  assert.deepEqual(diffJson({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } }), []);
  assert.deepEqual(diffJson("same", "same"), []);
});

test("a field emptied, a field filled and a field changed are told apart, by their path", () => {
  const before = { phone: "+14155550100", email: "a@x.test", contact_information: { website: "https://acme.test", fax: "" }, employees: 100 };
  const after = { phone: "", contact_information: { website: "https://acme.test", fax: "+1" }, employees: 250, extra: true };

  assert.deepEqual(diffJson(before, after), [
    { path: "phone", kind: "changed", before: "+14155550100", after: "" },
    { path: "email", kind: "removed", before: "a@x.test" },
    { path: "contact_information.fax", kind: "changed", before: "", after: "+1" },
    { path: "employees", kind: "changed", before: 100, after: 250 },
    { path: "extra", kind: "added", after: true },
  ]);
});

test("lists of plain values are compared by value: which codes were dropped or added", () => {
  assert.deepEqual(diffJson({ unspsc_codes: ["84111501", "84111601", "80101500"] }, { unspsc_codes: ["84111501", "84111701"] }), [
    { path: "unspsc_codes[]", kind: "removed", before: "84111601" },
    { path: "unspsc_codes[]", kind: "removed", before: "80101500" },
    { path: "unspsc_codes[]", kind: "added", after: "84111701" },
  ]);
});

test("other lists are compared by position", () => {
  assert.deepEqual(diffJson({ ids: [{ key: "EIN", value: "1" }, { key: "VAT", value: "2" }] }, { ids: [{ key: "EIN", value: "1" }] }), [
    { path: "ids[1]", kind: "removed", before: { key: "VAT", value: "2" } },
  ]);
  assert.deepEqual(diffJson({ ids: [{ key: "EIN", value: "1" }] }, { ids: [{ key: "EIN", value: "9" }] }), [{ path: "ids[0].value", kind: "changed", before: "1", after: "9" }]);
});

test("a value of another kind, and plain values, are a change of the whole", () => {
  assert.deepEqual(diffJson({ a: [1] }, { a: "x" }), [{ path: "a", kind: "changed", before: [1], after: "x" }]);
  assert.deepEqual(diffJson(1, 2), [{ path: "(value)", kind: "changed", before: 1, after: 2 }]);
});

test("a very different pair of values lists a limited number of differences", () => {
  const many = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`k${index}`, index]));
  assert.ok(diffJson(many, {}).length <= 300);
});

test("emptied values are recognised", () => {
  for (const empty of [null, undefined, "", []]) assert.equal(isEmptyValue(empty), true);
  for (const full of [0, false, "x", [0], {}]) assert.equal(isEmptyValue(full), false);
});
