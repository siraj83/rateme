BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

ALTER TABLE rateme_access.sessions DROP CONSTRAINT IF EXISTS sessions_kind_check;
ALTER TABLE rateme_access.sessions ADD CONSTRAINT sessions_kind_check
    CHECK (kind IN ('restaurant', 'admin', 'readiness'));

-- This row carries no identity and cannot authenticate or expire into cleanup.
INSERT INTO rateme_access.sessions (digest, kind, identity, expires_at)
VALUES (repeat('0', 64), 'readiness', '{}'::jsonb, 'infinity')
ON CONFLICT (digest) DO NOTHING;

ALTER POLICY rateme_session_insert ON rateme_access.sessions
    WITH CHECK (rateme_access.ctx('scope') = 'session'
        AND digest = rateme_access.ctx('target') AND kind IN ('restaurant', 'admin'));
ALTER POLICY rateme_session_delete ON rateme_access.sessions
    USING (rateme_access.ctx('scope') = 'session'
        AND digest = rateme_access.ctx('target') AND kind IN ('restaurant', 'admin'));

INSERT INTO public.rateme_schema_migrations (version) VALUES ('004_session_readiness') ON CONFLICT DO NOTHING;
COMMIT;
