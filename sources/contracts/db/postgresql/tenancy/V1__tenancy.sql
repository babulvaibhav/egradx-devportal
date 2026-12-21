-- =====================================================================================
-- egradx-tenancy: the organisation the current work runs as, read by every row-level
-- security policy (contracts/tenancy/README.md).
--
-- The SDK sets two session settings each time it hands out a connection:
--   app.org_id            the organisation's id, or '' when there is none
--   egradx.org_required   'on' or 'off' (egradx.tenancy.require-org)
-- Once a session has set app.org_id, current_setting returns '' rather than null after
-- it is cleared, so '' and null both mean "no organisation".
--
-- No organisation and required 'on' (also the value when the setting was never made):
-- the function raises, so work that forgot to choose an organisation fails at once.
-- The error's SQLSTATE is EGT01, egradx-tenancy's own, so it is told apart from a refused write (42501).
-- Required 'off': it returns null, the policy matches no row, reads come back empty and
-- writes are refused.
--
-- Policies call it as (SELECT egradx_org_id()), so PostgreSQL works it out once per
-- statement rather than once per row.
-- =====================================================================================
CREATE OR REPLACE FUNCTION egradx_org_id(setting_name TEXT DEFAULT 'app.org_id') RETURNS UUID
    LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE
    org TEXT := nullif(current_setting(setting_name, true), '');
BEGIN
    IF org IS NULL THEN
        IF coalesce(nullif(current_setting('egradx.org_required', true), ''), 'on') = 'on' THEN
            RAISE EXCEPTION 'egradx-tenancy: no organisation is set for this work'
                USING ERRCODE = 'EGT01',
                      HINT = 'Run it as an organisation (EgradxOrgScope.runAs) or call it signed in with an organisation.';
        END IF;
        RETURN NULL;
    END IF;
    RETURN org::UUID;
END
$$;
