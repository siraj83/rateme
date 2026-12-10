BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

CREATE TABLE IF NOT EXISTS rateme_access.sessions (
    digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
    kind text NOT NULL CHECK (kind IN ('restaurant','admin')),
    identity jsonb NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rateme_sessions_expiry ON rateme_access.sessions (expires_at);
ALTER TABLE rateme_access.sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rateme_access.sessions FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON rateme_access.sessions TO rateme_runtime;

DROP POLICY IF EXISTS rateme_session_read ON rateme_access.sessions;
CREATE POLICY rateme_session_read ON rateme_access.sessions FOR SELECT TO rateme_runtime
    USING (rateme_access.ctx('scope') = 'session' AND digest = rateme_access.ctx('target'));
DROP POLICY IF EXISTS rateme_session_insert ON rateme_access.sessions;
CREATE POLICY rateme_session_insert ON rateme_access.sessions FOR INSERT TO rateme_runtime
    WITH CHECK (rateme_access.ctx('scope') = 'session' AND digest = rateme_access.ctx('target'));
DROP POLICY IF EXISTS rateme_session_delete ON rateme_access.sessions;
CREATE POLICY rateme_session_delete ON rateme_access.sessions FOR DELETE TO rateme_runtime
    USING (rateme_access.ctx('scope') = 'session' AND digest = rateme_access.ctx('target'));

INSERT INTO public.rateme_schema_migrations (version) VALUES ('003_server_sessions') ON CONFLICT DO NOTHING;
COMMIT;
