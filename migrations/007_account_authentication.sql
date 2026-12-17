BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS authentication_disabled_at timestamptz;

CREATE TABLE IF NOT EXISTS rateme_access.account_authentication_audit (
    user_id uuid PRIMARY KEY REFERENCES public.users,
    restaurant_id uuid NOT NULL REFERENCES public.restaurants,
    operator_name name NOT NULL,
    authorization_reference text NOT NULL,
    disabled_at timestamptz NOT NULL,
    revoked_sessions integer NOT NULL
);
ALTER TABLE rateme_access.account_authentication_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rateme_access.account_authentication_audit FROM PUBLIC, rateme_runtime;

DO $$ BEGIN
    IF to_regprocedure('rateme_access.restaurant_credentials_including_disabled()') IS NULL THEN
        ALTER FUNCTION rateme_access.restaurant_credentials() RENAME TO restaurant_credentials_including_disabled;
    END IF;
END $$;
REVOKE ALL ON FUNCTION rateme_access.restaurant_credentials_including_disabled() FROM PUBLIC, rateme_runtime;

CREATE OR REPLACE FUNCTION rateme_access.restaurant_credentials()
RETURNS TABLE(id uuid, restaurant_id uuid, phone varchar, email text, password_hash text,
              restaurant_name text, slug text, logo_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT c.* FROM rateme_access.restaurant_credentials_including_disabled() c
    JOIN public.users u ON u.id = c.id
    WHERE u.authentication_disabled_at IS NULL
$$;

CREATE OR REPLACE FUNCTION rateme_access.lock_restaurant_session_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.kind = 'restaurant' THEN
        PERFORM 1 FROM public.users
         WHERE id::text = NEW.identity->>'user_id'
           AND restaurant_id::text = NEW.identity->>'restaurant_id'
           AND authentication_disabled_at IS NULL
         FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Restaurant authentication unavailable' USING ERRCODE = 'RM401';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER rateme_restaurant_session_identity
BEFORE INSERT OR UPDATE ON rateme_access.sessions
FOR EACH ROW EXECUTE FUNCTION rateme_access.lock_restaurant_session_identity();

CREATE OR REPLACE FUNCTION rateme_access.disable_restaurant_authentication(
    target_user uuid, expected_restaurant uuid, authorization_reference text
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    disabled_at timestamptz;
    revoked integer;
BEGIN
    IF authorization_reference IS NULL OR authorization_reference !~ '^[A-Za-z0-9_./:-]{1,120}$' THEN
        RAISE EXCEPTION 'A valid authorization reference is required' USING ERRCODE = '22023';
    END IF;

    SELECT authentication_disabled_at INTO disabled_at FROM public.users
     WHERE id = target_user AND restaurant_id = expected_restaurant FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account identity does not match' USING ERRCODE = '22023';
    END IF;
    IF disabled_at IS NOT NULL THEN RETURN 0; END IF;

    disabled_at := clock_timestamp();
    UPDATE public.users SET authentication_disabled_at = disabled_at WHERE id = target_user;

    DELETE FROM rateme_access.sessions
     WHERE kind = 'restaurant' AND identity->>'user_id' = target_user::text;
    GET DIAGNOSTICS revoked = ROW_COUNT;

    INSERT INTO rateme_access.account_authentication_audit
        VALUES (target_user, expected_restaurant, session_user, authorization_reference, disabled_at, revoked);
    RETURN revoked;
END
$$;

CREATE OR REPLACE FUNCTION rateme_access.release_validation_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT count(*) = 2 FROM public.rateme_schema_migrations
     WHERE version IN ('006_release_validation', '007_account_authentication')
$$;

REVOKE ALL ON FUNCTION rateme_access.restaurant_credentials(),
    rateme_access.release_validation_ready(), rateme_access.lock_restaurant_session_identity(),
    rateme_access.disable_restaurant_authentication(uuid, uuid, text) FROM PUBLIC, rateme_runtime;
GRANT EXECUTE ON FUNCTION rateme_access.restaurant_credentials(),
    rateme_access.release_validation_ready() TO rateme_runtime;

INSERT INTO public.rateme_schema_migrations(version) VALUES ('007_account_authentication')
ON CONFLICT DO NOTHING;
COMMIT;
