BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

-- Includes archived branches. Any existing collision aborts the transaction.
CREATE UNIQUE INDEX IF NOT EXISTS branches_unique_normalized_name
    ON public.branches (restaurant_id, lower(btrim(regexp_replace(normalize(name, NFC), '[[:space:]]+', ' ', 'g'))));

ALTER TABLE public.reviews ALTER COLUMN customer_name DROP NOT NULL;

CREATE OR REPLACE FUNCTION rateme_access.canonical_phone(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
    SELECT CASE WHEN char_length(value) <= 40 THEN '0' || substring(
        translate(value, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹ ()-', '01234567890123456789')
        FROM '^(?:0|[+]218|00218)(9[1-6][0-9]{7})$'
    ) END
$$;

LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;
-- Reserve one key per existing number even when several legacy accounts share it.
CREATE TABLE IF NOT EXISTS rateme_access.reserved_registration_phones (
    phone text PRIMARY KEY
);
ALTER TABLE rateme_access.reserved_registration_phones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rateme_access.reserved_registration_phones FROM PUBLIC, rateme_runtime;
INSERT INTO rateme_access.reserved_registration_phones(phone)
SELECT DISTINCT rateme_access.canonical_phone(phone)
FROM public.users WHERE rateme_access.canonical_phone(phone) IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION rateme_access.reserve_registration_phone()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE canonical text := rateme_access.canonical_phone(NEW.phone);
BEGIN
    IF TG_OP = 'UPDATE' AND canonical IS NOT DISTINCT FROM rateme_access.canonical_phone(OLD.phone) THEN
        RETURN NEW;
    END IF;
    IF canonical IS NOT NULL THEN
        INSERT INTO rateme_access.reserved_registration_phones(phone) VALUES (canonical);
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION rateme_access.reserve_registration_phone() FROM PUBLIC, rateme_runtime;
DROP TRIGGER IF EXISTS reserve_registration_phone ON public.users;
CREATE TRIGGER reserve_registration_phone BEFORE INSERT OR UPDATE OF phone ON public.users
FOR EACH ROW EXECUTE FUNCTION rateme_access.reserve_registration_phone();

CREATE OR REPLACE FUNCTION rateme_access.restaurant_credentials()
RETURNS TABLE(id uuid, restaurant_id uuid, phone varchar, email text, password_hash text,
              restaurant_name text, slug text, logo_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH input AS (
        SELECT rateme_access.ctx('phone') AS literal,
               rateme_access.canonical_phone(rateme_access.ctx('phone')) AS canonical
        WHERE rateme_access.ctx('scope') = 'restaurant_login'
    ), matching AS (
        SELECT u.id, u.phone = input.literal AS exact
        FROM input CROSS JOIN public.users u
        WHERE u.phone = input.literal
           OR (input.canonical IS NOT NULL AND rateme_access.canonical_phone(u.phone) = input.canonical)
    ), selected AS (
        SELECT id FROM matching WHERE exact
        UNION ALL
        SELECT id FROM matching WHERE (SELECT count(*) FROM matching) = 1 AND NOT exact
    )
    SELECT u.id, u.restaurant_id, u.phone, u.email, u.password_hash, r.name, r.slug, r.logo_url
    FROM selected JOIN public.users u ON u.id = selected.id
    JOIN public.restaurants r ON r.id = u.restaurant_id
    WHERE (SELECT count(*) FROM selected) = 1
$$;

INSERT INTO public.rateme_schema_migrations(version) VALUES ('006_release_validation')
ON CONFLICT DO NOTHING;
COMMIT;
