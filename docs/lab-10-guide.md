# Lab 10: step-by-step guide

Everything here targets the **Stage** workspace. Production is reviewed, never deployed.

## 1. CI/CD hardening (workbook page 7): done

The plan in [cicd-hardening.md](cicd-hardening.md) was approved and [the patch](cicd-hardening.patch) is applied. Do not apply it again.

## 2. Create the customer-key secret

Customer IDs are small numbers, so a plain hash can be reversed by counting. The app uses a keyed hash instead.

1. In your own terminal: `openssl rand -hex 32`
2. Add it to `.env` as `CUSTOMER_KEY_SECRET=<value>`. You will add the same value to GitHub in step 4.

Keep it stable: changing it makes existing history unfindable and lets an old event send again.

## 3. Check locally, then commit on a new branch

```bash
npm test
npm run typecheck
aio app test
aio app build
git switch -c lab-10-productionize
git add .gitignore .github app.commerce.config.ts app.config.yaml docs package.json package-lock.json scripts src test
git status      # .env, .aio, workspace.json, .claude and .agents must NOT be staged
git commit -m "Productionize customer welcome app"
```

Commit `cfc674a` ("Initial workspace from Dev Agent") stays as the untouched generated baseline.

## 4. GitHub Environments (workbook page 8)

Use a **separate terminal**. Never paste these values into an AI chat, issue or pull request.

1. Developer Console > project > **Stage**: confirm **App Builder Data Services** and **I/O Management API** are listed.
2. Download a fresh `workspace.json`, then run `aio app use path/to/workspace.json` and choose merge.
3. Run the workbook's `aio config ls --json | jq -e ...` check. It must print `true`.
4. Print the 14 values: `bash .claude/skills/appbuilder-cicd-pipeline/assets/fetch-secrets.sh`.
   Ignore its advice about `_STAGE` suffixes and repository secrets; Adobe's workflows use Environment secrets with unsuffixed names.
5. GitHub > repository > Settings > Environments:

| Environment | Secrets | Protection |
| --- | --- | --- |
| `stage` | The 14 Stage values | No required reviewer, so pull requests can test |
| `stage-deploy` | The same 14, plus `CUSTOMER_KEY_SECRET` | Required reviewer; deployment branch `main` only |
| `production` | None in a shared class | Required reviewer |

6. `SCOPES` must be comma-separated with no brackets or quotes. `AIO_PROJECT_WORKSPACE_DETAILS_SERVICES` must be JSON.
7. Fill in the credential table in [release-evidence.md](release-evidence.md), then delete `workspace.json`.

Required reviewers on a **private** repository need a paid GitHub plan. If you are the only reviewer, leave "Prevent self-review" off.

## 5. Pull request, then Stage (workbook page 9, parts 1 and 2)

1. `git push -u origin lab-10-productionize`, then open a pull request into `main`.
2. Both PR jobs must pass, with no deployment and no approval request.
3. Merge with **Create a merge commit**. Squashing would lose the generated baseline.
4. Actions > *AIO App CI - Stage*: it validates, then waits. Check that it names Stage, then approve.

If it targets `production` or deploys before you approve, cancel it.

## 6. Finish the Stage installation

1. `aio app db status` must report the database as provisioned.
2. In Commerce App Management, upgrade the app to 1.2.1. If no upgrade is offered, uninstall and reinstall it.
3. `aio app db index list welcome_delivery_history` must show `uq_attempt_id` and `ix_customer_event_time`. If not, reinstall.
4. Delete the old log, which contains **raw email addresses**: `aio app state del welcome-log`
5. No role change is needed: the view is not ACL-protected since 1.2.1 (see the release evidence).

## 7. Smoke test (workbook page 9, part 3)

1. Register one synthetic customer on the storefront, for example `lab10.test@example.com`.
2. Customers > All Customers: select that customer > Actions > **Welcome Delivery History**. Expect one `delivered` row with a capture ID.
3. Redeliver the event. Save this **outside the repository** as `event.json`, using the customer's real ID and exact `created_at`:

```json
{"data":{"value":{"id":123,"email":"lab10.test@example.com","created_at":"2026-12-23 11:00:00","updated_at":"2026-12-23 11:00:00"}}}
```

```bash
aio rt action invoke customer-welcome/customer-welcome-handler --param-file event.json --result
aio app state list --match "delivery-*"
aio app logs
```

Expect `already_welcomed`, one State record for that customer, still one history row, and no name, email or credential in the logs.
Also check a customer with no history: the view must say "No welcome delivery attempts yet", not show an error.

## 8. Rehearse rollback (workbook page 9, part 4)

Rollback needs **two** hardened commits on `main`. Do not roll back to a commit from before this lab: that code stores raw emails.

1. Open and merge a second pull request, such as the evidence you have gathered so far. Approve its Stage deployment.
2. Run `git fetch && git log --first-parent --format='%H %s' -2 origin/main`. The first line is current, the second is previous.
3. Actions > *AIO App CI - Stage* > Run workflow > paste the **previous** SHA > approve > repeat the smoke test > save the run URL.
4. Run it again with the **current** SHA and verify Stage once more.

## 9. Release package and wrap-up (workbook pages 10 and 11)

Complete [release-evidence.md](release-evidence.md), confirm *AIO App CI - Production* has never run, and leave the decision as NOT APPROVED.
Do not publish a GitHub Release during the lab: that is the Production trigger.
