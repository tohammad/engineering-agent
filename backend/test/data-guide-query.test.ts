import assert from "node:assert/strict";
import test from "node:test";
import { checkQuery, cleanResult, revive } from "../src/features/data-guide/query.js";
import { normalizeData } from "../src/platform/policy/data.js";

const policy = normalizeData({
  collections: [
    { name: "suppliers", about: "Supplier companies", fields: ["name", "country", "status", "riskScore", "createdAt", "owner"], masked: ["email", "phone", "taxId"], categorical: ["status", "country"] },
    { name: "relationships", about: "Buyer to supplier links", fields: "*", masked: ["contactEmail"], categorical: ["state"] },
  ],
})!;
const ok = (request: unknown) => {
  const check = checkQuery(policy, request);
  assert.equal(check.ok, true, check.ok ? "" : check.reason);
  return check as Extract<ReturnType<typeof checkQuery>, { ok: true }>;
};
const refused = (request: unknown, why: RegExp) => {
  const check = checkQuery(policy, request);
  assert.equal(check.ok, false, "should have been refused");
  if (!check.ok) assert.match(check.reason, why);
};

test("counts, categories and grouped totals are allowed, with the limits added", () => {
  ok({ collection: "suppliers", op: "count", filter: { country: "GB", riskScore: { $gt: 70 }, createdAt: { $gte: { $date: "2026-01-01" } } } });
  const listed = ok({ collection: "suppliers", op: "distinct", field: "status" });
  assert.equal(listed.plan.maxTimeMs, 10_000);
  const grouped = ok({ collection: "suppliers", op: "aggregate", pipeline: [{ $match: { status: "active" } }, { $group: { _id: "$country", total: { $sum: 1 } } }, { $sort: { total: -1 } }], limit: 9999 });
  assert.equal(grouped.plan.limit, 50, "the row cap wins");
});

test("a collection or field outside the policy is refused", () => {
  refused({ collection: "users", op: "count" }, /not a collection you may ask about/);
  refused({ collection: "suppliers", op: "count", filter: { internalNotes: "x" } }, /not a field you may use in suppliers/);
  ok({ collection: "relationships", op: "count", filter: { anythingAtAll: 1 } });
});

test("personal fields are refused wherever they appear: a key, a path, a nested path, an expression", () => {
  refused({ collection: "suppliers", op: "count", filter: { email: "a@b.com" } }, /personal or secret/);
  refused({ collection: "suppliers", op: "count", filter: { "owner.phone": "1" } }, /personal or secret/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: "$owner.email", n: { $sum: 1 } } }] }, /personal or secret/);
  refused({ collection: "suppliers", op: "count", filter: { $expr: { $eq: ["$taxId", "1"] } } }, /personal or secret/);
  refused({ collection: "relationships", op: "aggregate", pipeline: [{ $group: { _id: "$contactEmail", n: { $sum: 1 } } }] }, /personal or secret/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: "$country", n: { $sum: 1 } } }, { $project: { taxId: 1 } }] }, /personal or secret/);
});

test("anything that runs code, writes, or opens a whole document is refused", () => {
  refused({ collection: "suppliers", op: "count", filter: { $where: "sleep(1000)" } }, /\$where is not allowed/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: null, n: { $sum: 1 } } }, { $out: "x" }] }, /pipeline stage must be/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $merge: { into: "x" } }] }, /pipeline stage must be/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: null, all: { $accumulator: {} } } }] }, /\$accumulator is not allowed/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: "$$ROOT", n: { $sum: 1 } } }] }, /whole documents/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: { $getField: { field: "email", input: "$$CURRENT" } } } }] }, /not allowed|whole documents/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: null, n: { $sum: 1 } } }, { $replaceRoot: { newRoot: "$$ROOT" } }] }, /pipeline stage must be/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $lookup: { from: "users", localField: "owner", foreignField: "_id", as: "u" } }, { $group: { _id: null, n: { $sum: 1 } } }] }, /\$lookup may only reach/);
  ok({ collection: "suppliers", op: "aggregate", pipeline: [{ $lookup: { from: "relationships", localField: "name", foreignField: "supplier", as: "r" } }, { $group: { _id: null, n: { $sum: 1 } } }] });
});

test("without allow_rows no document comes back, and raw values cannot be collected", () => {
  refused({ collection: "suppliers", op: "find", filter: {} }, /Documents cannot be returned/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $match: { status: "active" } }] }, /group|count/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: "$country", names: { $push: "$name" } } }] }, /raw values/);
  refused({ collection: "suppliers", op: "distinct", field: "name" }, /cannot be listed/);
  const open = normalizeData({ allow_rows: true, collections: [{ name: "suppliers", fields: ["name", "status"], masked: ["email"], categorical: [] }] })!;
  const found = checkQuery(open, { collection: "suppliers", op: "find", filter: { status: "active" }, projection: { name: 1 }, limit: 5 });
  assert.equal(found.ok, true);
  assert.equal(checkQuery(open, { collection: "suppliers", op: "find", projection: { email: 1 } }).ok, false);
});

test("odd requests are refused, not crashed on", () => {
  refused(null, /json object/);
  refused([], /json object/);
  refused({ collection: "suppliers", op: "drop" }, /op must be/);
  refused({ collection: "suppliers", op: "aggregate" }, /needs a pipeline/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: [{ $match: {}, $group: {} }] }, /pipeline stage must be/);
  refused({ collection: "suppliers", op: "aggregate", pipeline: Array.from({ length: 13 }, () => ({ $match: {} })) }, /too many stages/);
  let deep: Record<string, unknown> = { country: "GB" };
  for (let index = 0; index < 60; index += 1) deep = { $and: [deep] };
  refused({ collection: "suppliers", op: "count", filter: deep }, /nested too deeply/);
});

test("results lose masked fields and anything that looks like an email, and are cut when long", () => {
  const suppliers = policy.collections[0];
  const cleaned = cleanResult(policy, suppliers, { rows: [{ name: "Acme", email: "a@b.com", note: "write to boss@acme.com now", owner: { phone: "123", city: "Leeds" } }] });
  assert.deepEqual(cleaned.value, { rows: [{ name: "Acme", note: "write to [hidden] now", owner: { city: "Leeds" } }] });
  assert.equal(cleaned.hidden, 3);
  const long = cleanResult(policy, suppliers, { rows: Array.from({ length: 500 }, (_, index) => ({ name: `Supplier ${index} ${"x".repeat(60)}` })) }, 1000);
  assert.equal(long.cut, true);
});

test("dates and ids written as json become real values only where they stand alone", () => {
  const made = revive({ createdAt: { $gte: { $date: "2026-01-01" } }, _id: { $oid: "abc" }, other: { $date: "x", extra: 1 } }, { date: (iso) => `D(${iso})`, oid: (hex) => `O(${hex})` });
  assert.deepEqual(made, { createdAt: { $gte: "D(2026-01-01)" }, _id: "O(abc)", other: { $date: "x", extra: 1 } });
});

test("a policy with a field both allowed and masked is a mistake", () => {
  assert.throws(() => normalizeData({ collections: [{ name: "a", fields: ["x"], masked: ["x"] }] }), /both allowed and masked/);
  assert.throws(() => normalizeData({ collections: [] }), /needs collections/);
  assert.throws(() => normalizeData({ max_rows: 9999, collections: [{ name: "a" }] }), /max_rows/);
});
