# CI/CD hardening plan (approved and applied 2026-12-23)

The workflows in `.github/workflows` are Adobe's `aio app add ci` output plus this diff: [cicd-hardening.patch](cicd-hardening.patch).
Adobe's setup, `oauth_sts`, `build` and `deploy` actions and their secret names are preserved.

## Job graph

```text
Pull request     validate (no secrets) --> test (environment: stage; same-repository branches only)
Push to main     resolve --> validate --> [reviewer] --> deploy (environment: stage-deploy)
Manual rollback  resolve (SHA must be on main) --> validate --> [reviewer] --> deploy (environment: stage-deploy)
GitHub Release   evidence + validate --> [reviewer] --> deploy (environment: production)
```

`validate` runs a secret scan, `npm ci`, `npm test`, `aio app build`, a type check and the generated-artifact check.

## What changes from Adobe's scaffold, and why

| Change | Reason |
| --- | --- |
| PR `test` command replaced by `aio app test` | Adobe's action runs `jest --passWithNoTests ./test`, not `aio app test`, so it would miss this app's suites |
| Node 20 to 24 | Matches the `nodejs:24` actions; the Commerce libraries need 22 or later |
| `npm i` to `npm ci` | Builds exactly the reviewed lockfile |
| PR matrix reduced to Ubuntu | Only Ubuntu deploys, and fewer machines receive Stage values |
| Actions pinned to commit SHAs | A moved tag cannot change what runs with credentials |
| Stage deploy uses `stage-deploy` | Reviewers there do not block pull-request tests |
| `@lezer/lr` pinned to 1.4.13 inside the CLI (added after the patch) | 1.4.14 breaks every web build with "Undefined dialect json specified" |
| `IMSORGID` also passed as `AIO_PROJECT_ORG_IMS__ORG__ID` (added after the patch) | Without it the App Management post-deploy hook fails with "org-mismatch" |
| `CUSTOMER_KEY_SECRET` passed to deploy | The app needs it for one-way customer keys |

## Threat analysis

| Threat | Control | What remains |
| --- | --- | --- |
| Fork PR steals credentials | Forks run only `validate`; `pull_request_target` is never used | None known |
| Trusted-branch PR steals Stage values | Limited to people with write access; no Production values or `CUSTOMER_KEY_SECRET` | A malicious writer could still read Stage values |
| Unreviewed code reaches Stage | Reviewer on `stage-deploy`; SHA must be on `main` | Depends on protecting `main` |
| Wrong workspace | Job fails unless the workspace name matches | None known |
| Two deployments collide | One concurrency group per workspace | None known |
| Secrets in Git or artifacts | Secret scan, tracked-file check, and only three named evidence files uploaded | Scanners can miss unusual formats |
| Accidental Production release | Evidence file must be approved, that commit must have passed Stage, then a reviewer | Depends on configuring the reviewer |

## Credential rotation

1. Developer Console > Stage > OAuth Server-to-Server > add a second client secret.
2. Update `CLIENTSECRET` in `stage` and `stage-deploy`, then run a Stage deployment.
3. Delete the old client secret and update the credential table in the evidence file.

To revoke in an emergency, delete the client secret first. `CUSTOMER_KEY_SECRET` is not part of routine rotation: changing it orphans history and resets duplicate protection.
