# Impact Analysis - <STORY_KEY>

**Jira:** <the story's link, as the prompt gives it>
**Story:** <one line>
**Repositories:** <the repositories that change>

Write it as the developer would, in plain words a reviewer understands at once. Keep it short and only about what this story changes. Name the files, functions, routes, data and messages you read in the code.

## 1. SUMMARY

What changes and why, in two to four sentences.

**In scope:** <what this story does>
**Out of scope:** <what it does not do>

## 2. IMPACTED AREA

### <repository>

* `<path>` — <what changes>

**Not changed:** <repositories or areas you read and left alone, with the reason>

## 3. APPROACH

Numbered steps, in the order the work is done. Name shared libraries that must be rebuilt first, and a migration only when the schema changes.

## 4. RISKS

Only the real ones: compatibility, paid or external calls, security, existing data. Write "None" when there are none.

## 5. ACCEPTANCE CRITERIA

* **AC1:** <criterion> — <how it is met>
