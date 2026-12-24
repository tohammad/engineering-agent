# Impact Analysis - <STORY_KEY>

**Issue:** <ISSUE_URL>
**Story:** <one-line story summary>
**Primary repo:** <repository>
**Depends on:** <tickets, APIs, or "none">

A one-line summary is not this document. Fill every section from the code you read. Name functions, files, routes, data stores, and events or messages with their payload fields. The subtask document after `--- SUBTASKS ---` must give each subtask a Description, a Files list, and Acceptance Criteria. Developer Testing is the last subtask and includes numbered steps.

## 1. OBJECTIVE AND SCOPE

State the outcome, the cost or compatibility constraints, then:

**In scope**

* <repository> — <behavior>

**Out of scope**

* <explicit non-goals>

## 2. PROBLEM STATEMENT

Describe the current failure in the existing code path. Name the endpoint, screen, data store, or message. Do not invent a new architecture.

## 3. IMPACTED AREA

One subsection per affected repository. Use a table of area, files, and change.

### **<repository>** (primary)

| Area | Files | Change |
|------|--------|--------|
| | | |

### **Not changed**

| Area | Reason |
|------|--------|
| | |

## 4. CURRENT VS TARGET FLOW

Number the current steps, then the target steps. Call out cache, auth, and transaction boundaries.

## 5. RECOMMENDED SOLUTION

The smallest change that satisfies the acceptance criteria inside the existing frameworks and patterns of each repository.

## 6. IMPLEMENTATION APPROACH

Ordered steps. Name repositories in the order they must change. Include data migration scripts only when the story requires them. Name shared libraries that must be rebuilt first.

## 7. RISK AND CONSIDERATIONS

* Backward compatibility
* Paid or external API calls
* Security and authorization
* Data already in production

## 8. ACCEPTANCE CRITERIA VERIFICATION

| Criterion | How it is satisfied |
|-----------|---------------------|
| | |
