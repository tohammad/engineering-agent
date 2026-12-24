# Root cause report: <KEY> – <one line: what is wrong>

## Summary
Two or three sentences: what the user sees, why it happens, and the recommended fix. A developer reading only this knows what to do.

- **Severity:** critical | high | medium | low, and why (who is affected and how badly)
- **Confidence in the root cause:** high | medium | low, and what would raise it
- **Area:** the repositories and modules involved

## What happens
The symptom, with the exact error text, status code, wrong value, or screen. Say who sees it and when it started, if known.

## Evidence
What you actually found, each item with where it came from. Separate what you verified from what you infer.
- Code: file:line and what it does
- Logs: the line, its time, its service
- Data or configuration: the value and where it is read
- Git history: the commit that introduced it, when it can be found

## How to reproduce
Numbered steps from a known starting point, with the data needed. If it cannot be reproduced here, say why and what would be needed.

## Root cause
The cause, not the symptom. Name the file, function, and line, and say why it is wrong: the wrong assumption, the missing check, the race, the bad data, the changed contract.
Include the chain from the cause to the symptom, one step per line.

## Why it was not caught
Which test, review, or check should have caught it, and why it did not.

## Proposed fix
The recommended change, file by file, and why it is the right one. If there is a second option, say what it costs and why it is not the first choice.

## Regression tests to add
The tests that fail without the fix and pass with it: the level (unit, integration, end to end), the file, and the case.

## Risks and what else may be affected
Other callers, data already stored wrongly, other places with the same mistake (list them), and anything that needs a data fix or a release note.

## Open questions
What you could not determine and who could answer it.
