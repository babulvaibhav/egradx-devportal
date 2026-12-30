# egradx-approvals contract

Approval requests on an application's own records: a purchase request (OmniServe, delegation of authority), a firewall change (OmniTrace, owner then security), a remote session (Observalent, two-person), a document (DMS, up to 10 steps), a command (FacilitQ, maker-checker). Every SDK uses the same tables ([db/postgresql/approvals/V1__approvals.sql](../db/postgresql/approvals/V1__approvals.sql)), the same rules ([test-vectors/approvals-rules.json](../test-vectors/approvals-rules.json)), the same HTTP API ([openapi/approvals.yaml](../openapi/approvals.yaml)) and the same events.

## 1. Model

- A **request** is for one record: `type` (`<app>.<record>`, lower case, at most 64 characters) and `entity_id` (text, at most 200), in one organisation. At most one request per record is `PENDING` (a unique index; a second start answers `APPROVAL_ALREADY_PENDING`).
- It has 1 to `max-steps` (10) **steps** (none only when approved by policy, below), decided in order. A step's **mode** is `ANY` (one approval completes it) or `ALL` (every task must be approved). It names 1 to `max-approvers-per-step` (20) **approvers**: `USER` (a user id), `ROLE` (a role name; egradx-auth's organisation role by name, an app role as `app:role`) or `AUTHORITY` (a permission name).
- A step may carry an **amount band**: it applies when the request's amount is above `min_amount` (exclusive) and at most `max_amount` (inclusive). Bands and the request's amount must be in one currency; a band without an amount is refused at start. Steps that do not apply are `SKIPPED` at start. When no step applies the request is `APPROVED` at once (`autoApproved`). An application may also record an **outright approval by its own policy** (`approvedByPolicy`, a reason of 1 to 2000 characters): such a request has no steps and is `APPROVED` as it starts, `completed_by` null, `completion_comment` the reason, with the started and completed audit records and the requested and completed events (`autoApproved` true, `comment` the reason). A request with steps never has a reason; one with neither is refused.
- When a step starts, it gets one **task** per approver, due `due_seconds` later if set.
- Request status: `PENDING`, `APPROVED`, `REJECTED`, `WITHDRAWN`, `EXPIRED`. Step status: `WAITING`, `PENDING`, `APPROVED`, `REJECTED`, `SKIPPED`, `CANCELLED`. Task status: `PENDING`, `APPROVED`, `REJECTED`, `DELEGATED`, `REASSIGNED`, `ESCALATED`, `CANCELLED`.

## 2. Changing a request

Each change runs in one transaction that first locks the request's row (`SELECT … FOR UPDATE`, by `id` and `organization_id`). A request the caller may not see answers 404.

| Change | Who | Effect |
|---|---|---|
| Approve | a person the rules (section 3) give a task to | the task `APPROVED`; when the step's outcome is `APPROVED`, its other pending tasks `CANCELLED`, the step `APPROVED`, the next `WAITING` step starts; none left: the request `APPROVED`, `completed_by` the last approver |
| Reject | as approve; a comment is required (`reject-comment-required`) | the task `REJECTED`, every pending task `CANCELLED`, the step `REJECTED`, later steps `CANCELLED`, the request `REJECTED` |
| Delegate | as approve | the task `DELEGATED` (`decided_by` the caller), a new `USER` task for the named member with the same `due_at` and `delegated_from` |
| Reassign | `egradx.approvals.manage` | a pending task `REASSIGNED`, a new `USER` task as for delegation |
| Withdraw | the requester, or `egradx.approvals.manage` | pending tasks and open steps `CANCELLED`, the request `WITHDRAWN` |

The new person of a delegation or reassignment must be a member of the organisation and pass `handOver` (section 3).

## 3. Rules

Pinned by the vectors; every SDK implements them as pure functions.

- **Step outcome:** `REJECTED` when any task is rejected; else, ignoring tasks `DELEGATED`, `REASSIGNED`, `ESCALATED` and `CANCELLED`: `ANY` is `APPROVED` with an approved task, `ALL` is `APPROVED` when every remaining task is approved (and there is one); else `PENDING`.
- **May the person decide now** (in this order): not `PENDING` → `APPROVAL_NOT_PENDING`; four-eyes (`forbid_self`, the default) and the person asked → `APPROVAL_SELF_APPROVAL`; the person is in `excluded_approvers` → `APPROVAL_SEPARATION_OF_DUTIES`; the person approved or rejected a task of the current step → `APPROVAL_ALREADY_DECIDED`; `distinct_approvers` (the default) and the person approved a task of an earlier step → `APPROVAL_SEPARATION_OF_DUTIES`; no pending task of the current step matches the person → `APPROVAL_NOT_APPROVER`. Otherwise the task decided is the first matching pending task of the current step, `USER` before `ROLE` before `AUTHORITY`, then in the order made.
- **Hand over** to a target: the requester under four-eyes → `APPROVAL_SELF_APPROVAL`; excluded → `APPROVAL_SEPARATION_OF_DUTIES`; decided a task of the current step → `APPROVAL_ALREADY_DECIDED`; under distinct approvers, approved an earlier step → `APPROVAL_SEPARATION_OF_DUTIES`.
- **Who may see a request:** the requester; anyone who decided one of its tasks or matches an approver of any step or escalation; holders of `egradx.approvals.read` or `.manage`.
- Refusals other than `APPROVAL_NOT_PENDING` are audited as `DENIED` with the code as reason.

## 4. HTTP API

Under `/egradx/approvals`, for a signed-in person in an organisation (service accounts are refused). Requests are started by the application's code, never over HTTP.

| Method and path | What |
|---|---|
| `GET /tasks?limit=50` | the tasks the caller can decide now, oldest first (1 to 200) |
| `GET ?type=&entityId=` | the record's requests the caller may see, newest first (at most 200) |
| `GET /{id}` | a request with its steps and tasks |
| `POST /{id}/approve` `{comment}` | approve |
| `POST /{id}/reject` `{comment}` | reject |
| `POST /{id}/delegate` `{userId, comment}` | delegate the caller's task |
| `POST /{id}/tasks/{taskId}/reassign` `{userId, comment}` | reassign (manage) |
| `POST /{id}/withdraw` `{comment}` | withdraw |

Comments are at most 2000 characters. Every route belongs to the licence feature `egradx.approvals`.

## 5. Events and sweep

Published through egradx-platform-events in the change's transaction, subject and ordering key the request's id, `organizationid` its organisation. Every `data` has `approvalId`, `type`, `entityId`, `title`, `requestedBy`, `amount` (text), `currency`.

| Type | Extra data |
|---|---|
| `egradx.approval.requested.v1` | — |
| `egradx.approval.tasks.assigned.v1` | `step`, `stepName`, `mode`, `tasks` [`taskId`, `approverKind`, `approver`, `dueAt`] |
| `egradx.approval.decided.v1` | `step`, `taskId`, `decision` (`APPROVED`/`REJECTED`), `decidedBy`, `comment` |
| `egradx.approval.completed.v1` | `status`, `completedBy`, `comment`, `autoApproved`, `approvedBy` |
| `egradx.approval.task.overdue.v1` | `step`, `stepName`, `taskId`, `approverKind`, `approver`, `dueAt` |

The **sweep** (job `egradx.approvals.sweep`, every `sweep-every`, 5 minutes) expires pending requests past `expires_at` (`EXPIRED`, completed event); for each step with overdue pending tasks: when the step has `escalate_to` and `escalated_at` is null, its pending tasks become `ESCALATED`, one task per escalation approver opens (no due time) and `escalated_at` is set; otherwise each overdue task raises `task.overdue` and `reminded_at` is set, again after `reminder-every` (24 hours).

Audit actions: `approval.request.started`, `.completed`, `.withdrawn`, `.expired`; `approval.task.approved`, `.rejected`, `.delegated`, `.reassigned`, `.escalated`; recorded against the application's record (`type`, `entity_id`).
