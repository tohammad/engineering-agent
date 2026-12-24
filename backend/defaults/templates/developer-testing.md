# Developer Testing - <STORY_KEY>

## Related ticket

<STORY_KEY>

Write from the code that shipped. Every case names the route or screen, the action, and the status, text, or row a tester can check. A one-line scenario is not acceptable. Do not describe a control, a charge, or a message the code does not implement.

## Test scenarios

### Positive

* The happy path, with the request or screen, the expected status or text, and the row or payload that changes

### Notifications

Required when the change sends a message or writes an audit event. If it sends none, write `None.` and name the function you checked.

* Who receives each message, the template or event name, the payload fields, and who must not receive a second message
* A rejected request sends no message and writes no success event

### Negative

* A case that must not change state, with the expected status or message

### Error handling

* A missing record, a denied call, or a downstream failure, and the expected result

## Commands executed

Record the exact command and the repository it ran in.

| Repository | Command | Result |
|------------|---------|--------|
| | | |

## Database or API verification

Database queries, emitted events or messages, or API requests used to confirm the change, when the story touches persisted data or events.

## Known limitations

What was not executed, and why.

## Developer sign-off

Pass or fail, with remaining risks.
