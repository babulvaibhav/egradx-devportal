-- =====================================================================================
-- egradx-approvals: approval requests on an application's records, their steps and the
-- tasks people decide (contracts/approvals/README.md). Applied by the library itself into
-- egradx_approvals_schema_history. Every SDK (Java, Node, Python) uses these tables.
--
-- Every row belongs to an organisation; every statement filters by organization_id (the
-- SDK's own tables carry no row-level security policy, as egradx-file-storage's).
-- =====================================================================================

-- One request for approval of one application record (type + entity_id).
-- status: PENDING, APPROVED, REJECTED, WITHDRAWN, EXPIRED.
CREATE TABLE egradx_approval (
    id                  UUID PRIMARY KEY,
    organization_id     UUID           NOT NULL,
    type                VARCHAR(64)    NOT NULL,              -- omniserve.purchase, omnitrace.fwchange
    entity_id           VARCHAR(200)   NOT NULL,
    title               VARCHAR(300),
    requested_by        UUID           NOT NULL,
    amount              NUMERIC(24, 4),
    currency            VARCHAR(3),
    data                JSONB          NOT NULL DEFAULT '{}'::jsonb,
    status              VARCHAR(16)    NOT NULL,
    current_step        INTEGER,                              -- null once complete
    forbid_self         BOOLEAN        NOT NULL DEFAULT true,  -- four-eyes: the requester never decides
    distinct_approvers  BOOLEAN        NOT NULL DEFAULT true,  -- one person approves at most one step
    excluded_approvers  UUID[]         NOT NULL DEFAULT '{}',  -- separation of duties across requests
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT now(),
    expires_at          TIMESTAMPTZ,
    completed_at        TIMESTAMPTZ,
    completed_by        UUID,
    completion_comment  VARCHAR(2000)
);
-- At most one request in progress per record.
CREATE UNIQUE INDEX uq_egradx_approval_pending ON egradx_approval (organization_id, type, entity_id) WHERE status = 'PENDING';
CREATE INDEX idx_egradx_approval_entity ON egradx_approval (organization_id, type, entity_id, created_at DESC);
CREATE INDEX idx_egradx_approval_expiry ON egradx_approval (expires_at) WHERE status = 'PENDING' AND expires_at IS NOT NULL;

-- The steps, in order (step_index from 0). mode ANY: one approval completes the step; ALL: every
-- open task must be approved. A step applies when the request's amount is above min_amount (if
-- set) and at most max_amount (if set); otherwise it is SKIPPED when the request starts.
-- status: WAITING, PENDING, APPROVED, REJECTED, SKIPPED, CANCELLED.
CREATE TABLE egradx_approval_step (
    approval_id   UUID           NOT NULL REFERENCES egradx_approval (id) ON DELETE CASCADE,
    step_index    INTEGER        NOT NULL,
    name          VARCHAR(100)   NOT NULL,
    mode          VARCHAR(8)     NOT NULL,
    approvers     JSONB          NOT NULL,                     -- [{"kind":"ROLE","value":"finance"}, ...]
    escalate_to   JSONB          NOT NULL DEFAULT '[]'::jsonb,
    min_amount    NUMERIC(24, 4),
    max_amount    NUMERIC(24, 4),
    due_seconds   BIGINT,
    status        VARCHAR(16)    NOT NULL,
    started_at    TIMESTAMPTZ,
    completed_at  TIMESTAMPTZ,
    escalated_at  TIMESTAMPTZ,                               -- set once its overdue tasks went to escalate_to
    PRIMARY KEY (approval_id, step_index)
);

-- One task per approver of a started step. approver_kind USER (approver is a user id), ROLE
-- (a role name) or AUTHORITY (a permission name). status: PENDING, APPROVED, REJECTED,
-- DELEGATED, REASSIGNED, ESCALATED, CANCELLED. A delegated, reassigned or escalated task is
-- replaced by new tasks (delegated_from names the task a delegated or reassigned one came from).
CREATE TABLE egradx_approval_task (
    id               UUID PRIMARY KEY,
    approval_id      UUID           NOT NULL REFERENCES egradx_approval (id) ON DELETE CASCADE,
    organization_id  UUID           NOT NULL,
    step_index       INTEGER        NOT NULL,
    approver_kind    VARCHAR(16)    NOT NULL,
    approver         VARCHAR(200)   NOT NULL,
    status           VARCHAR(16)    NOT NULL,
    created_at       TIMESTAMPTZ    NOT NULL DEFAULT now(),
    due_at           TIMESTAMPTZ,
    reminded_at      TIMESTAMPTZ,
    decided_by       UUID,
    decided_at       TIMESTAMPTZ,
    comment          VARCHAR(2000),
    delegated_from   UUID
);
CREATE INDEX idx_egradx_approval_task_approval ON egradx_approval_task (approval_id, step_index);
CREATE INDEX idx_egradx_approval_task_open ON egradx_approval_task (organization_id, approver_kind, approver) WHERE status = 'PENDING';
CREATE INDEX idx_egradx_approval_task_due ON egradx_approval_task (due_at) WHERE status = 'PENDING' AND due_at IS NOT NULL;
