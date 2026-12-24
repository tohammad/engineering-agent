# Applications

One folder per application. A story runs against the application whose `projects` list holds its key prefix.

```text
applications/
  <id>/
    application.yaml   projects, source control, repositories, conventions, integration tests
    instructions.md    agent rules for this application (optional)
    tools/             tracker, source control, or database tools this application can use (optional)
    logs.yaml          CloudWatch log groups for the Investigate tab (optional)
    templates/         overrides for backend/templates/*.md (optional)
```

`demo/` is a sample application, so a fresh checkout has something to run against. Edit it into your own application, or delete it and start from a starter in `backend/starter-config/examples/applications/` (GitHub, GitLab, Bitbucket, or AWS CodeCommit):

```bash
cp -r backend/starter-config/examples/applications/github "$AGENT_CONFIG_DIR/applications/my-app"
```

Then set `id`, `projects`, the source control `namespace`, and the repositories. Copy a file from `backend/starter-config/examples/tools/` into `tools/` when a run should be able to select another host or a database. Copy `examples/logs.yaml` to `logs.yaml` and name each environment's log groups when the Investigate tab should search CloudWatch. See `backend/README.md` for every field.
