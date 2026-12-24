import assert from "node:assert/strict";
import test from "node:test";
import { triageFailure, triageSummary } from "../src/pipeline/testing/triage.js";

const kind = (message: string) => triageFailure(message).kind;

test("an unreachable application is an environment problem, not a product one", () => {
  assert.equal(kind("page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:4200/"), "environment");
  assert.equal(kind("Error: connect ECONNREFUSED 127.0.0.1:3000"), "environment");
});

test("sign-in and permission trouble is an account problem", () => {
  assert.equal(kind("Sign-in failed: invalid credentials"), "account");
  assert.equal(kind("Request failed with status 403"), "account");
});

test("a wrong selector is a test problem", () => {
  assert.equal(kind("Error: strict mode violation: getByRole('button') resolved to 3 elements"), "test");
  assert.equal(kind("TypeError: Cannot read properties of undefined (reading 'click')"), "test");
});

test("a missing element is possibly the test, an assertion mismatch possibly the product", () => {
  const missing = triageFailure("locator.click: Timeout 30000ms exceeded.\nwaiting for getByText('Order Summary')");
  assert.equal(missing.kind, "test");
  assert.equal(missing.confidence, "possible");
  assert.equal(kind("expect(received).toHaveText(expected)\nExpected: 'Order Summary'\nReceived: 'Profile'"), "product");
});

test("a bare timeout is a possible environment problem and anything else is unknown", () => {
  assert.equal(kind("Test timeout of 60000ms exceeded, timed out"), "environment");
  assert.equal(kind("something odd"), "unknown");
  assert.equal(kind(""), "unknown");
});

test("colour codes in the message do not hide the cause", () => {
  assert.equal(kind("\u001b[31mnet::ERR_NAME_NOT_RESOLVED\u001b[39m"), "environment");
});

test("the summary groups failures by cause, biggest first", () => {
  const summary = triageSummary([{ triage: triageFailure("ECONNREFUSED") }, { triage: triageFailure("ECONNREFUSED") }, { triage: triageFailure("strict mode violation") }, {}]);
  assert.deepEqual(summary, [{ kind: "environment", count: 2 }, { kind: "test", count: 1 }, { kind: "unknown", count: 1 }]);
});
