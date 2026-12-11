BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));
DO $$
BEGIN
    IF (SELECT count(*) FROM public.rateme_schema_migrations WHERE version IN (
        '001_launch_readiness', '002_runtime_rls', '003_server_sessions', '004_session_readiness'
    )) <> 4 THEN
        RAISE EXCEPTION 'Apply Rate Me migrations 001 through 004 before 005';
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS rateme_access.write_freeze (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    frozen boolean NOT NULL,
    frozen_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
    legacy_import_xid xid8
);
INSERT INTO rateme_access.write_freeze (frozen) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;
REVOKE ALL ON rateme_access.write_freeze FROM PUBLIC, rateme_runtime;

CREATE TABLE IF NOT EXISTS rateme_access.write_freeze_approvals (
    freeze_xid xid8 PRIMARY KEY,
    manifest_digest bytea NOT NULL,
    evidence_digest text NOT NULL CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
    evidence_reference text NOT NULL CHECK (evidence_reference ~ '^[A-Za-z0-9_.:/-]{1,120}$'),
    approved_by name NOT NULL,
    approved_at timestamptz NOT NULL
);
REVOKE ALL ON rateme_access.write_freeze_approvals FROM PUBLIC, rateme_runtime;

-- Grant this function only to a separately authenticated evidence reviewer.
CREATE OR REPLACE FUNCTION rateme_access.approve_write_reconciliation(
    expected_operations jsonb, expected_current jsonb, evidence_sha256 text, evidence_ref text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    epoch xid8;
BEGIN
    PERFORM pg_advisory_xact_lock(14311205, 1);
    SELECT frozen_xid INTO epoch FROM rateme_access.write_freeze WHERE singleton AND frozen;
    IF epoch IS NULL OR epoch = pg_current_xact_id()
       OR jsonb_typeof(expected_operations) IS DISTINCT FROM 'array'
       OR jsonb_typeof(expected_current) IS DISTINCT FROM 'array'
       OR evidence_sha256 IS NULL OR evidence_sha256 !~ '^[0-9a-f]{64}$'
       OR evidence_ref IS NULL OR evidence_ref !~ '^[A-Za-z0-9_.:/-]{1,120}$'
       OR evidence_ref LIKE 'db-export/%' THEN
        RAISE EXCEPTION 'Independent payment evidence approval required' USING ERRCODE = 'RM503';
    END IF;

    INSERT INTO rateme_access.write_freeze_approvals AS approval
        (freeze_xid, manifest_digest, evidence_digest, evidence_reference, approved_by, approved_at)
    VALUES (epoch, sha256(convert_to(jsonb_build_array(expected_operations, expected_current)::text, 'UTF8')),
            evidence_sha256, evidence_ref, session_user, clock_timestamp())
    ON CONFLICT (freeze_xid) DO UPDATE SET
        manifest_digest = EXCLUDED.manifest_digest,
        evidence_digest = EXCLUDED.evidence_digest,
        evidence_reference = EXCLUDED.evidence_reference,
        approved_at = EXCLUDED.approved_at
    WHERE approval.approved_by = session_user;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Freeze already approved by another reviewer' USING ERRCODE = 'RM503';
    END IF;
END;
$$;


CREATE OR REPLACE FUNCTION rateme_access.require_writes() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    is_frozen boolean;
BEGIN
    -- Transaction locks work with a transaction pooler. A queued exclusive lock
    -- rejects new writers while transactions already holding the shared lock drain.
    IF NOT pg_try_advisory_xact_lock_shared(14311205, 1) THEN
        RAISE EXCEPTION 'Rate Me writes are unavailable' USING ERRCODE = 'RM503';
    END IF;

    -- A locking read also rejects a stale repeatable-read snapshot.
    LOCK TABLE rateme_access.write_freeze IN ROW SHARE MODE NOWAIT;
    SELECT frozen INTO is_frozen FROM rateme_access.write_freeze
    WHERE singleton FOR SHARE NOWAIT;
    IF is_frozen IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'Rate Me writes are unavailable' USING ERRCODE = 'RM503';
    END IF;
EXCEPTION
    WHEN lock_not_available OR serialization_failure OR undefined_table OR insufficient_privilege THEN
        RAISE EXCEPTION 'Rate Me writes are unavailable' USING ERRCODE = 'RM503';
END;
$$;

CREATE OR REPLACE FUNCTION rateme_access.guard_protected_writes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF TG_RELID = 'public.subscription_payment_operations'::regclass AND TG_OP = 'INSERT'
       AND EXISTS (SELECT 1 FROM rateme_access.write_freeze
                   WHERE singleton AND frozen AND legacy_import_xid = pg_current_xact_id_if_assigned()) THEN
        RETURN NULL;
    END IF;
    PERFORM rateme_access.require_writes();
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    protected_table regclass;
BEGIN
    FOREACH protected_table IN ARRAY ARRAY[
        'public.reviews'::regclass, 'public.subscriptions'::regclass,
        'public.subscription_payment_operations'::regclass, 'public.platform_activity_logs'::regclass
    ] LOOP
        EXECUTE format('CREATE OR REPLACE TRIGGER rateme_write_freeze
            BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s
            FOR EACH STATEMENT EXECUTE FUNCTION rateme_access.guard_protected_writes()', protected_table);
        EXECUTE format('ALTER TABLE %s ENABLE ALWAYS TRIGGER rateme_write_freeze', protected_table);
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION rateme_access.freeze_writes() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(14311205, 1);
    UPDATE rateme_access.write_freeze SET frozen = true, frozen_xid = pg_current_xact_id() WHERE singleton;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Write freeze state missing' USING ERRCODE = 'RM503';
    END IF;
END;
$$;

-- Import only a reference explicitly attested by the operator and corroborated
-- by the recorded paid/refunded subscription history. No subscription is edited.
CREATE OR REPLACE FUNCTION rateme_access.import_legacy_payment(
    reference text, subscription uuid, payment_action text, plan uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(14311205, 1);
    IF NOT EXISTS (SELECT 1 FROM rateme_access.write_freeze
                   WHERE singleton AND frozen AND frozen_xid <> pg_current_xact_id()) THEN
        RAISE EXCEPTION 'Committed write freeze required' USING ERRCODE = 'RM503';
    END IF;

    IF reference IS NULL OR btrim(reference) = '' OR payment_action IS NULL
       OR payment_action NOT IN ('confirm', 'renew') OR NOT EXISTS (
        SELECT 1
        FROM public.platform_activity_logs AS log
        JOIN public.subscriptions AS s ON s.id = subscription AND s.restaurant_id = log.restaurant_id
        CROSS JOIN LATERAL (VALUES
            (coalesce(log.old_value->'subscription', log.old_value), NULL::text),
            (coalesce(log.new_value->'subscription', log.new_value), log.new_value->>'payment_action')
        ) AS history(payload, action)
        WHERE log.action = 'subscription_updated'
          AND history.payload->>'id' = subscription::text
          AND history.payload->>'payment_reference' = reference
          AND history.payload->>'plan_id' = plan::text
          AND history.payload->>'payment_status' IN ('paid', 'refunded')
          AND (history.action IS NULL OR history.action = payment_action)
    ) THEN
        RAISE EXCEPTION 'Legacy payment evidence missing' USING ERRCODE = 'RM503';
    END IF;

    -- The exception is scoped to the current transaction and ledger INSERT;
    -- it cannot be supplied through an application session setting.
    UPDATE rateme_access.write_freeze SET legacy_import_xid = pg_current_xact_id() WHERE singleton;
    INSERT INTO public.subscription_payment_operations (payment_reference, subscription_id, action, plan_id)
    VALUES (reference, subscription, payment_action, plan) ON CONFLICT (payment_reference) DO NOTHING;
    UPDATE rateme_access.write_freeze SET legacy_import_xid = NULL WHERE singleton;

    IF NOT EXISTS (SELECT 1 FROM public.subscription_payment_operations
                   WHERE payment_reference = reference AND subscription_id = subscription
                     AND action = payment_action AND plan_id = plan) THEN
        RAISE EXCEPTION 'Legacy payment conflicts with the ledger' USING ERRCODE = 'RM503';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION rateme_access.resume_writes(expected_operations jsonb, expected_current jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    is_frozen boolean;
    freeze_transaction xid8;
    actual_operations jsonb;
    actual_current jsonb;
BEGIN
    -- The reconciliation and state change see a stable ledger while writers
    -- are excluded. Reconciliation exceptions leave the committed freeze intact.
    PERFORM pg_advisory_xact_lock(14311205, 1);
    SELECT frozen, frozen_xid INTO is_frozen, freeze_transaction
    FROM rateme_access.write_freeze WHERE singleton FOR UPDATE;
    IF is_frozen IS DISTINCT FROM true OR freeze_transaction = pg_current_xact_id() THEN
        RAISE EXCEPTION 'Committed write freeze required' USING ERRCODE = 'RM503';
    END IF;

    -- The function owner must see all rows. Reject partial RLS visibility.
    IF row_security_active('public.subscriptions') OR
       row_security_active('public.subscription_payment_operations') OR
       row_security_active('public.platform_activity_logs') THEN
        RAISE EXCEPTION 'Complete financial visibility required' USING ERRCODE = 'RM503';
    END IF;

    IF jsonb_typeof(expected_operations) IS DISTINCT FROM 'array'
       OR jsonb_typeof(expected_current) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Payment reconciliation requires two manifest arrays' USING ERRCODE = 'RM503';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM rateme_access.write_freeze_approvals
        WHERE freeze_xid = freeze_transaction AND approved_by <> session_user
          AND manifest_digest = sha256(convert_to(jsonb_build_array(expected_operations, expected_current)::text, 'UTF8'))
    ) THEN
        RAISE EXCEPTION 'Independent approval does not match this freeze and manifest' USING ERRCODE = 'RM503';
    END IF;

    SELECT coalesce(jsonb_agg(to_jsonb(entry) ORDER BY entry.payment_reference COLLATE "C"), '[]')
    INTO actual_operations
    FROM (SELECT payment_reference, subscription_id, action, plan_id
          FROM public.subscription_payment_operations) AS entry;

    SELECT coalesce(jsonb_agg(to_jsonb(entry) ORDER BY entry.subscription_id), '[]')
    INTO actual_current
    FROM (SELECT id AS subscription_id, payment_reference, plan_id, status, payment_status, starts_at, ends_at
          FROM public.subscriptions
          WHERE payment_reference IS NOT NULL OR payment_status IN ('paid', 'refunded')) AS entry;

    IF actual_operations IS DISTINCT FROM (
        SELECT coalesce(jsonb_agg(item ORDER BY (item->>'payment_reference') COLLATE "C"), '[]')
        FROM jsonb_array_elements(expected_operations) AS manifest(item)
    ) OR actual_current IS DISTINCT FROM (
        SELECT coalesce(jsonb_agg(item ORDER BY (item->>'subscription_id') COLLATE "C"), '[]')
        FROM jsonb_array_elements(expected_current) AS manifest(item)
    ) THEN
        RAISE EXCEPTION 'Payment manifest differs from the database' USING ERRCODE = 'RM503';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.subscriptions AS s
        LEFT JOIN public.subscription_payment_operations AS op ON op.payment_reference = s.payment_reference
        WHERE (s.payment_reference IS NOT NULL OR s.payment_status IN ('paid', 'refunded'))
          AND (op.subscription_id IS DISTINCT FROM s.id OR op.plan_id IS DISTINCT FROM s.plan_id)
    ) OR EXISTS (
        SELECT 1
        FROM public.platform_activity_logs AS log
        CROSS JOIN LATERAL (VALUES
            (coalesce(log.old_value->'subscription', log.old_value), NULL::text),
            (coalesce(log.new_value->'subscription', log.new_value), log.new_value->>'payment_action')
        ) AS history(payload, action)
        LEFT JOIN public.subscription_payment_operations AS op
            ON op.payment_reference = history.payload->>'payment_reference'
        LEFT JOIN public.subscriptions AS s ON s.id = op.subscription_id
        WHERE log.action = 'subscription_updated'
          AND (history.payload->>'payment_reference' IS NOT NULL
               OR history.payload->>'payment_status' IN ('paid', 'refunded'))
          AND (op.payment_reference IS NULL
               OR op.subscription_id::text IS DISTINCT FROM history.payload->>'id'
               OR op.plan_id::text IS DISTINCT FROM history.payload->>'plan_id'
               OR s.restaurant_id IS DISTINCT FROM log.restaurant_id
               OR (history.action IS NOT NULL AND op.action IS DISTINCT FROM history.action))
    ) THEN
        RAISE EXCEPTION 'Unreconciled current or historical payment reference' USING ERRCODE = 'RM503';
    END IF;

    -- Check the latest recorded status for the current reference. If concurrent
    -- or historical records share that latest timestamp, all must agree.
    IF EXISTS (
        WITH latest AS (
            SELECT s.payment_status AS current_status, snapshot->>'payment_status' AS recorded_status,
                   dense_rank() OVER (PARTITION BY s.id ORDER BY log.created_at DESC NULLS LAST) AS position
            FROM public.subscriptions AS s
            JOIN public.platform_activity_logs AS log ON log.restaurant_id = s.restaurant_id
            CROSS JOIN LATERAL (SELECT coalesce(log.new_value->'subscription', log.new_value) AS snapshot) AS history
            WHERE log.action = 'subscription_updated' AND s.payment_reference IS NOT NULL
              AND snapshot->>'id' = s.id::text AND snapshot->>'payment_reference' = s.payment_reference
        )
        SELECT 1 FROM latest WHERE position = 1 AND recorded_status IS DISTINCT FROM current_status
    ) THEN
        RAISE EXCEPTION 'Current payment status differs from latest activity' USING ERRCODE = 'RM503';
    END IF;

    UPDATE rateme_access.write_freeze SET frozen = false WHERE singleton;
END;
$$;

REVOKE ALL ON FUNCTION rateme_access.require_writes(),
    rateme_access.guard_protected_writes(), rateme_access.freeze_writes(),
    rateme_access.import_legacy_payment(text, uuid, text, uuid),
    rateme_access.approve_write_reconciliation(jsonb, jsonb, text, text),
    rateme_access.resume_writes(jsonb, jsonb) FROM PUBLIC, rateme_runtime;
GRANT EXECUTE ON FUNCTION rateme_access.require_writes() TO rateme_runtime;

INSERT INTO public.rateme_schema_migrations (version) VALUES ('005_write_freeze') ON CONFLICT DO NOTHING;
COMMIT;
