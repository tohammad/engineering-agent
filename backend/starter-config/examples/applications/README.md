# Application starters

Each folder is a complete application for one source control host. To use one:

1. Copy the folder to `config/applications/<your-id>/`.
2. Set `projects` to your tracker project keys, `scm.namespace` (or `scm.region` for CodeCommit), and the repositories.
3. Add the credential variables named in the file to `backend/.env`.
4. To let a run select another host or a database, copy a starter from `backend/starter-config/examples/tools/` into your installation folder (`AGENT_CONFIG_DIR`, `applications/<your-id>/tools/`).
5. To search CloudWatch from the Investigate tab, copy `backend/starter-config/examples/logs.yaml` to your installation folder, `applications/<your-id>/logs.yaml` and set the log groups. Put `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in `backend/.env`.
5. Restart `npm run agent:listen` if it is running.

| Folder | Host | Credentials |
|--------|------|-------------|
| `bitbucket/` | Bitbucket Cloud | `BITBUCKET_EMAIL` and `BITBUCKET_API_TOKEN` |
| `github/` | GitHub or GitHub Enterprise Server | `GITHUB_TOKEN` |
| `gitlab/` | GitLab.com or self-managed GitLab | `GITLAB_TOKEN` |
| `codecommit/` | AWS CodeCommit | AWS profile or access keys |

The GitHub starter shows a full integration testing setup: services, a Playwright suite, and a command suite.
