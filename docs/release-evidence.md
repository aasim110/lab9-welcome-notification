# Release evidence: customer-welcome-notifier-lab9 1.2.1

Release decision: NOT APPROVED

Replace every TODO. Record links and names only, never credential values or customer data.

## Source

- Generated baseline: `cfc674a`
- Released commit: TODO
- Previous known-good commit: TODO
- Reviewed pull request: TODO

## Data inventory

| Place | Stored | Never stored |
| --- | --- | --- |
| State `delivery-<attempt ID>` (30 days; 3 minutes while sending) | Status, capture ID, completion time, error category | Name, email, raw customer ID, event, token |
| Database `welcome_delivery_history` | Attempt ID, one-way customer key, status, event/received/completion times, capture ID, error category | Same as above |
| Logs | Operation, phase, reason, error type, capture ID | Same as above |
| Sent to the welcome service, not stored by the app | Email, account creation time | Everything else |

- Attempt ID: keyed hash of customer ID and creation time, so redelivery resolves to the same attempt.
- Indexes: unique `attempt_id`; `customer_key` + newest `event_at` + `attempt_id`.
- Retries: a failed attempt may be retried; a delivered one is never re-sent.
- Known limit: if the service accepts a message but its reply is lost, or the action dies before recording the result, a retry can send again. Closing that gap needs an idempotency key supported by the welcome service.
- History access: `aclProtected` was removed in 1.2.1 because no Admin role could be granted in the training instance, so every Commerce Admin user can open the view. This deviates from the lab's ACL requirement; restore it before any Production release. The action still requires an Adobe token and this organisation.

## Checks

| Evidence | Result or link |
| --- | --- |
| Pull-request run (no deployment) | TODO |
| Stage deployment run and approver | TODO |
| Stage app URL | TODO |
| App installed at 1.2.1; both indexes present | TODO |
| One customer: one delivery, one State record, one history row | TODO |
| Redelivery returned `already_welcomed` | TODO |
| History view: result, empty and error states | TODO |
| Logs contain no personal data or credentials | TODO |
| Legacy `welcome-log` State key deleted | TODO |
| Rollback run, and restore run | TODO |
| Secret scan | TODO |
| Production workflow has never run | TODO |

## Credential owners

| Environment | Owner | Created | Rotate by | Revocation |
| --- | --- | --- | --- | --- |
| `stage` | TODO | TODO | TODO | Delete the client secret in Developer Console |
| `stage-deploy` | TODO | TODO | TODO | Same credential as `stage` |
| `production` | TODO | TODO | TODO | Not populated during the lab |
