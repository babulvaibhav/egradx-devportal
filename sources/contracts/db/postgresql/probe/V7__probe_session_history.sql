-- egradx-probe-service: stopping and enrolling again (docs/probe/stop-and-reenrol-design.md).
--
-- The probe view says why a probe stopped itself: its latest session's end_reason ("ended by an administrator"), and
-- a sign-in presenting the id of a session an administrator ended is told so. Both look up a probe's past sessions,
-- which only the live one was indexed for. No column changes: a probe that must enrol again after being enabled is
-- pending with enrolled_at set, and keeps its old keys only to check the machine's proof when it re-attaches.
CREATE INDEX idx_egradx_probe_session_probe ON egradx_probe_session (probe_id, started_at DESC);
