import assert from "node:assert/strict";
import test from "node:test";

import { catalogs, detectLocale, english, localeInfo } from "../../ui/src/i18n/locales/index.js";
import { placeholders, translate } from "../../ui/src/i18n/translate.js";

test("every language has the same keys' placeholders as English, and no key English does not have", () => {
  for (const [code, messages] of Object.entries(catalogs)) {
    for (const [key, text] of Object.entries(messages) as Array<[string, string]>) {
      assert.ok(key in english, `${code} has "${key}", which English does not`);
      assert.deepEqual(placeholders(text), placeholders(english[key]), `${code} "${key}" must keep the same {placeholders} as English`);
      assert.ok(text.trim().length > 0, `${code} "${key}" is empty`);
    }
  }
});

test("each language covers the whole screen text, so nothing falls back to English by accident", () => {
  const total = Object.keys(english).length;
  for (const code of Object.keys(localeInfo).filter((item) => item !== "en")) {
    const missing = Object.keys(english).filter((key) => !(key in catalogs[code]));
    assert.deepEqual(missing, [], `${code} is missing ${missing.length} of ${total}`);
  }
});

test("a language is chosen from the browser's list, and right-to-left languages say so", () => {
  assert.equal(detectLocale(["fr-CA", "en"]), "fr");
  assert.equal(detectLocale(["ja", "ur-PK"]), "ur");
  assert.equal(detectLocale(["ja"]), "en");
  assert.equal(detectLocale([]), "en");
  assert.deepEqual(Object.entries(localeInfo).filter(([, info]) => info.dir === "rtl").map(([code]) => code).sort(), ["ar", "ur"]);
});

test("translation fills placeholders, falls back to English, and shows the key when nothing has it", () => {
  assert.equal(translate(catalogs.es, english, "tasks.running", { n: 3 }), "3 en curso");
  assert.equal(translate({}, english, "tasks.running", { n: 3 }), "3 running");
  assert.equal(translate({}, english, "no.such.key"), "no.such.key");
  assert.equal(translate({}, { a: "Hi {name}" }, "a"), "Hi {name}", "a missing parameter is left visible, not dropped");
});
