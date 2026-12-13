import assert from "node:assert/strict";
import test from "node:test";
import { defaultPrivacy, maskText, totalFound, type PrivacySettings } from "../src/platform/privacy/masker.js";

const settings: PrivacySettings = { ...defaultPrivacy, salt: "test-salt" };
const mask = (text: string, over: Partial<PrivacySettings> = {}) => maskText(text, { ...settings, ...over });

test("emails are masked, the same address gets the same stand-in, and made-up test domains are left alone", () => {
  const out = mask("Contact jane.doe@acme-corp.com or JANE.DOE@acme-corp.com, cc bob@supplier.co.uk. Test: qa@example.com");
  assert.equal(out.found.email, 3);
  assert.doesNotMatch(out.text, /jane\.doe|bob@/i);
  const ids = [...out.text.matchAll(/\[EMAIL#([0-9a-f]{4})\]/g)].map((match) => match[1]);
  assert.equal(ids[0], ids[1], "the same address, the same stand-in");
  assert.notEqual(ids[0], ids[2]);
  assert.match(out.text, /qa@example\.com/);
});

test("the stand-in depends on the install's salt, so it cannot be matched against known values", () => {
  const a = mask("jane@acme-corp.com", { salt: "one" }).text;
  const b = mask("jane@acme-corp.com", { salt: "two" }).text;
  assert.notEqual(a, b);
});

test("phone numbers: international, US style and labelled are masked; ordinary numbers are not", () => {
  const out = mask("Call +44 20 7946 0958, (415) 555-2671, 212-555-0188 or phone: 07911 123456. Order 100234 shipped, 2026-11-03, v20.19.6, port 27018.");
  assert.equal(out.found.phone, 4);
  assert.match(out.text, /Order 100234 shipped, 2026-11-03, v20\.19\.6, port 27018/);
});

test("bank accounts: a valid IBAN is masked, an invalid one is not; labelled account numbers are masked", () => {
  const out = mask("IBAN GB82 WEST 1234 5698 7654 32 and DE89370400440532013000, bad GB00 WEST 1234 5698 7654 32, account number: 12345678, sort code: 40-47-84");
  assert.equal(out.found["bank-account"], 4);
  assert.match(out.text, /bad GB00 WEST/);
});

test("an IBAN followed by an uppercase word is still found whole", () => {
  const out = mask("Pay GB82 WEST 1234 5698 7654 32 NOW");
  assert.equal(out.found["bank-account"], 1);
  assert.match(out.text, /Pay \[BANK_ACCOUNT#[0-9a-f]{4}\] NOW/);
});

test("card numbers need to pass the Luhn check; national and tax ids are found by label or shape", () => {
  const out = mask("card 4111 1111 1111 1111, not a card 4111 1111 1111 1112, ssn 123-45-6789, VAT: GB123456789, tax id: 12-3456789, order id: 12345");
  assert.equal(out.found.card, 1);
  assert.equal(out.found["national-id"], 1);
  assert.equal(out.found["tax-id"], 2);
  assert.match(out.text, /4111 1111 1111 1112/);
  assert.match(out.text, /order id: 12345/);
});

test("person names are masked where the field says they are names, in json and in plain lines", () => {
  const json = mask('{"firstName":"Maria","lastName":"Gonzalez-Pérez","companyName":"Acme Industries","createdByUserFirstName":"Tom"}');
  assert.equal(json.found["person-name"], 3);
  assert.match(json.text, /"companyName":"Acme Industries"/);
  const plain = mask("contact name: Maria Gonzalez\nfull_name: Ada Lovelace\nlegal name: Acme Ltd");
  assert.equal(plain.found["person-name"], 2);
  assert.match(plain.text, /legal name: Acme Ltd/);
});

test("birth dates, postal addresses and public IP addresses are masked; private and local addresses are not", () => {
  const out = mask('dob: 1984-03-12, "street1":"12 Baker Street", "postalCode":"NW1 6XE", client 203.0.113.42 via 10.0.0.5 and 192.168.1.20 and 127.0.0.1');
  assert.equal(out.found["birth-date"], 1);
  assert.equal(out.found["postal-address"], 2);
  assert.equal(out.found["ip-address"], 1);
  assert.match(out.text, /10\.0\.0\.5 and 192\.168\.1\.20 and 127\.0\.0\.1/);
});

test("secrets are masked and counted as secrets", () => {
  const out = mask("key AKIAIOSFODNN7EXAMPLE and mongodb://root:hunter2hunter@db:27017/admin and password=S3cretValue!");
  assert.equal(out.found.secret, 3);
  assert.doesNotMatch(out.text, /AKIAIOSFODNN7EXAMPLE|hunter2hunter|S3cretValue/);
});

test("a category can be turned off, and text with nothing sensitive comes back as it was", () => {
  const text = "jane@acme-corp.com +44 20 7946 0958";
  const out = mask(text, { categories: ["phone"] });
  assert.match(out.text, /jane@acme-corp\.com/);
  assert.equal(out.found.phone, 1);
  const clean = mask("The supplier risk score is 82 and the status is published.");
  assert.equal(clean.text, "The supplier risk score is 82 and the status is published.");
  assert.equal(totalFound(clean.found), 0);
});

test("samples show the stand-ins in place and never the original value", () => {
  const out = mask("Please send the invoice to jane.doe@acme-corp.com today, thanks.");
  assert.equal(out.samples.length, 1);
  assert.match(out.samples[0], /send the invoice to \[EMAIL#[0-9a-f]{4}\] today/);
  assert.doesNotMatch(out.samples[0], /jane/);
});

test("masking twice changes nothing more, and a long document is handled", () => {
  const once = mask("a@acme-corp.com b@acme-corp.com");
  assert.equal(mask(once.text).text, once.text);
  const big = "line of text with jane@acme-corp.com in it\n".repeat(5000);
  const started = Date.now();
  assert.equal(mask(big).found.email, 5000);
  assert.ok(Date.now() - started < 3000, "fast enough");
});
