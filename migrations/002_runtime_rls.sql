BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

-- Provision the group separately. The deployer owns schema objects. A separate
-- server-only LOGIN inherits this group, never ownership or migration rights.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_roles WHERE rolname = 'rateme_runtime'
          AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
          AND NOT rolcreaterole AND NOT rolcreatedb
    ) THEN
        RAISE EXCEPTION 'Provision the unprivileged rateme_runtime group before applying 002';
    END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS rateme_access;
REVOKE ALL ON SCHEMA rateme_access FROM PUBLIC;
GRANT USAGE ON SCHEMA public, rateme_access TO rateme_runtime;

CREATE OR REPLACE FUNCTION rateme_access.ctx(key text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT NULLIF(current_setting('rateme.' || key, true), '') $$;

CREATE OR REPLACE FUNCTION rateme_access.uuid_setting(key text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT rateme_access.ctx(key)::uuid $$;

-- The only owner-context operations. Fixed SQL, fully qualified names, no
-- dynamic SQL, and no unscoped credential enumeration.
CREATE OR REPLACE FUNCTION rateme_access.admin_credentials()
RETURNS TABLE(id uuid, username text, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
    SELECT a.id, a.username, a.password_hash FROM public.platform_admins a
    WHERE rateme_access.ctx('scope') = 'admin_login'
      AND a.username = rateme_access.ctx('username')
$$;

CREATE OR REPLACE FUNCTION rateme_access.restaurant_credentials()
RETURNS TABLE(id uuid, restaurant_id uuid, phone varchar, email text, password_hash text,
              restaurant_name text, slug text, logo_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
    SELECT u.id, u.restaurant_id, u.phone, u.email, u.password_hash, r.name, r.slug, r.logo_url
    FROM public.users u JOIN public.restaurants r ON r.id = u.restaurant_id
    WHERE rateme_access.ctx('scope') = 'restaurant_login' AND u.phone = rateme_access.ctx('phone')
$$;

CREATE OR REPLACE FUNCTION rateme_access.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
    SELECT EXISTS (SELECT 1 FROM public.platform_admins a
                   WHERE a.id = rateme_access.uuid_setting('actor'))
$$;

CREATE TABLE IF NOT EXISTS rateme_access.canary (id integer PRIMARY KEY CHECK (id = 1));
INSERT INTO rateme_access.canary VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE rateme_access.canary ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rateme_probe ON rateme_access.canary;
CREATE POLICY rateme_probe ON rateme_access.canary FOR SELECT TO rateme_runtime
    USING (id = 1 AND rateme_access.ctx('scope') = 'readiness');
GRANT SELECT ON rateme_access.canary TO rateme_runtime;

GRANT SELECT ON public.restaurants, public.branches, public.products, public.reviews,
    public.plans, public.plan_features, public.platform_settings, public.subscriptions,
    public.subscription_payment_operations, public.platform_activity_logs TO rateme_runtime;
GRANT SELECT (id, username) ON public.platform_admins TO rateme_runtime;
GRANT SELECT (id, restaurant_id, phone, email) ON public.users TO rateme_runtime;
GRANT INSERT ON public.restaurants, public.branches, public.products, public.reviews,
    public.plan_features, public.platform_settings, public.subscriptions,
    public.subscription_payment_operations, public.platform_activity_logs TO rateme_runtime;
GRANT INSERT (restaurant_id, email, phone, password_hash, phone_verified) ON public.users TO rateme_runtime;
REVOKE UPDATE ON public.restaurants, public.branches, public.products, public.plans,
    public.plan_features, public.platform_settings, public.subscriptions FROM rateme_runtime;
GRANT UPDATE (name, logo_url, description, address, phone, google_maps_url) ON public.restaurants TO rateme_runtime;
GRANT UPDATE (name, address, google_maps_url, updated_at, is_active) ON public.branches TO rateme_runtime;
GRANT UPDATE (name, price, image_url, is_visible) ON public.products TO rateme_runtime;
GRANT UPDATE (name, price, max_products, max_branches, max_reviews, is_active) ON public.plans TO rateme_runtime;
GRANT UPDATE (feature_value) ON public.plan_features TO rateme_runtime;
GRANT UPDATE (platform_name, platform_name_ar, logo_url, website, email, phone, whatsapp, address,
    currency, currency_code, invoice_prefix, invoice_footer, trial_days, updated_at)
    ON public.platform_settings TO rateme_runtime;
GRANT UPDATE (status, payment_status, payment_reference, plan_id, starts_at, ends_at)
    ON public.subscriptions TO rateme_runtime;
GRANT DELETE ON public.branches, public.products TO rateme_runtime;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_payment_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rateme_select ON public.restaurants;
CREATE POLICY rateme_select ON public.restaurants FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant', 'register') AND id = rateme_access.uuid_setting('tenant'))
        OR (rateme_access.ctx('scope') IN ('public_slug') AND slug = rateme_access.ctx('slug'))
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_insert ON public.restaurants;
CREATE POLICY rateme_insert ON public.restaurants FOR INSERT TO rateme_runtime
    WITH CHECK (((rateme_access.ctx('scope') IN ('register') AND id = rateme_access.uuid_setting('tenant')) AND phone = rateme_access.ctx('phone')));

DROP POLICY IF EXISTS rateme_update ON public.restaurants;
CREATE POLICY rateme_update ON public.restaurants FOR UPDATE TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant') AND id = rateme_access.uuid_setting('tenant')))
    WITH CHECK ((rateme_access.ctx('scope') IN ('tenant') AND id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_select ON public.users;
CREATE POLICY rateme_select ON public.users FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('register') AND phone = rateme_access.ctx('phone'))
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_insert ON public.users;
CREATE POLICY rateme_insert ON public.users FOR INSERT TO rateme_runtime
    WITH CHECK (((rateme_access.ctx('scope') IN ('register') AND restaurant_id = rateme_access.uuid_setting('tenant')) AND phone = rateme_access.ctx('phone') AND phone_verified IS FALSE));

DROP POLICY IF EXISTS rateme_select ON public.platform_admins;
CREATE POLICY rateme_select ON public.platform_admins FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('activity') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_select ON public.branches;
CREATE POLICY rateme_select ON public.branches FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant', 'register') AND restaurant_id = rateme_access.uuid_setting('tenant'))
        OR (is_active IS TRUE AND (rateme_access.ctx('scope') IN ('public_slug') AND EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = branches.restaurant_id)))
        OR (rateme_access.ctx('scope') IN ('review') AND is_active IS TRUE AND id = rateme_access.uuid_setting('branch') AND EXISTS (SELECT 1 FROM public.products p WHERE p.restaurant_id = branches.restaurant_id))
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_insert ON public.branches;
CREATE POLICY rateme_insert ON public.branches FOR INSERT TO rateme_runtime
    WITH CHECK ((rateme_access.ctx('scope') IN ('tenant', 'register') AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_update ON public.branches;
CREATE POLICY rateme_update ON public.branches FOR UPDATE TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')))
    WITH CHECK ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_delete ON public.branches;
CREATE POLICY rateme_delete ON public.branches FOR DELETE TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')) AND is_main IS FALSE));

DROP POLICY IF EXISTS rateme_select ON public.products;
CREATE POLICY rateme_select ON public.products FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant'))
        OR (is_visible IS TRUE AND (rateme_access.ctx('scope') IN ('public_slug') AND EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = products.restaurant_id)))
        OR (rateme_access.ctx('scope') IN ('review', 'rating') AND is_visible IS TRUE AND id = rateme_access.uuid_setting('product'))
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_insert ON public.products;
CREATE POLICY rateme_insert ON public.products FOR INSERT TO rateme_runtime
    WITH CHECK ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_update ON public.products;
CREATE POLICY rateme_update ON public.products FOR UPDATE TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')))
    WITH CHECK ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_delete ON public.products;
CREATE POLICY rateme_delete ON public.products FOR DELETE TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant') AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_select ON public.reviews;
CREATE POLICY rateme_select ON public.reviews FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant', 'public_slug', 'rating', 'admin_read') AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = reviews.product_id))
        OR (rateme_access.ctx('scope') IN ('review') AND idempotency_key = rateme_access.uuid_setting('request') AND branch_id = rateme_access.uuid_setting('branch') AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = reviews.product_id)));

DROP POLICY IF EXISTS rateme_insert ON public.reviews;
CREATE POLICY rateme_insert ON public.reviews FOR INSERT TO rateme_runtime
    WITH CHECK ((rateme_access.ctx('scope') IN ('review') AND idempotency_key = rateme_access.uuid_setting('request') AND branch_id = rateme_access.uuid_setting('branch') AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = reviews.product_id) AND EXISTS (SELECT 1 FROM public.branches b JOIN public.products p ON p.restaurant_id = b.restaurant_id WHERE b.id = reviews.branch_id AND p.id = reviews.product_id)));

DROP POLICY IF EXISTS rateme_select ON public.plans;
CREATE POLICY rateme_select ON public.plans FOR SELECT TO rateme_runtime
    USING (rateme_access.ctx('scope') IN ('tenant')
        OR (rateme_access.ctx('scope') IN ('register') AND is_active IS TRUE)
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin())
        OR ((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_update ON public.plans;
CREATE POLICY rateme_update ON public.plans FOR UPDATE TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target')))
    WITH CHECK (((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_select ON public.plan_features;
CREATE POLICY rateme_select ON public.plan_features FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin())
        OR ((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND plan_id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_insert ON public.plan_features;
CREATE POLICY rateme_insert ON public.plan_features FOR INSERT TO rateme_runtime
    WITH CHECK (((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND plan_id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_update ON public.plan_features;
CREATE POLICY rateme_update ON public.plan_features FOR UPDATE TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND plan_id = rateme_access.uuid_setting('target')))
    WITH CHECK (((rateme_access.ctx('scope') IN ('plan_write') AND rateme_access.is_admin()) AND plan_id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_select ON public.platform_settings;
CREATE POLICY rateme_select ON public.platform_settings FOR SELECT TO rateme_runtime
    USING (rateme_access.ctx('scope') IN ('branding', 'register')
        OR (rateme_access.ctx('scope') IN ('admin_read', 'settings_write') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_insert ON public.platform_settings;
CREATE POLICY rateme_insert ON public.platform_settings FOR INSERT TO rateme_runtime
    WITH CHECK ((rateme_access.ctx('scope') IN ('settings_write') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_update ON public.platform_settings;
CREATE POLICY rateme_update ON public.platform_settings FOR UPDATE TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('settings_write') AND rateme_access.is_admin()))
    WITH CHECK ((rateme_access.ctx('scope') IN ('settings_write') AND rateme_access.is_admin()));

DROP POLICY IF EXISTS rateme_select ON public.subscriptions;
CREATE POLICY rateme_select ON public.subscriptions FOR SELECT TO rateme_runtime
    USING ((rateme_access.ctx('scope') IN ('tenant', 'register') AND restaurant_id = rateme_access.uuid_setting('tenant'))
        OR (rateme_access.ctx('scope') IN ('admin_read') AND rateme_access.is_admin())
        OR ((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target'))
        OR ((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND payment_reference = NULLIF(rateme_access.ctx('payment'), '')));

DROP POLICY IF EXISTS rateme_insert ON public.subscriptions;
CREATE POLICY rateme_insert ON public.subscriptions FOR INSERT TO rateme_runtime
    WITH CHECK (((rateme_access.ctx('scope') IN ('register') AND restaurant_id = rateme_access.uuid_setting('tenant')) AND status = 'trial' AND payment_status = 'pending' AND payment_reference IS NULL AND ends_at = trial_ends_at AND ends_at > starts_at));

DROP POLICY IF EXISTS rateme_update ON public.subscriptions;
CREATE POLICY rateme_update ON public.subscriptions FOR UPDATE TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target')))
    WITH CHECK (((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND id = rateme_access.uuid_setting('target')));

DROP POLICY IF EXISTS rateme_select ON public.subscription_payment_operations;
CREATE POLICY rateme_select ON public.subscription_payment_operations FOR SELECT TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND payment_reference = NULLIF(rateme_access.ctx('payment'), '')));

DROP POLICY IF EXISTS rateme_insert ON public.subscription_payment_operations;
CREATE POLICY rateme_insert ON public.subscription_payment_operations FOR INSERT TO rateme_runtime
    WITH CHECK ((((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND subscription_id = rateme_access.uuid_setting('target')) AND payment_reference = NULLIF(rateme_access.ctx('payment'), '')));

DROP POLICY IF EXISTS rateme_select ON public.platform_activity_logs;
CREATE POLICY rateme_select ON public.platform_activity_logs FOR SELECT TO rateme_runtime
    USING (((rateme_access.ctx('scope') IN ('activity') AND rateme_access.is_admin()) AND restaurant_id = rateme_access.uuid_setting('tenant')));

DROP POLICY IF EXISTS rateme_insert ON public.platform_activity_logs;
CREATE POLICY rateme_insert ON public.platform_activity_logs FOR INSERT TO rateme_runtime
    WITH CHECK (((rateme_access.ctx('scope') IN ('payment') AND rateme_access.is_admin()) AND admin_id = rateme_access.uuid_setting('actor') AND action = 'subscription_updated' AND EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.id = rateme_access.uuid_setting('target') AND s.restaurant_id = platform_activity_logs.restaurant_id)));



CREATE OR REPLACE FUNCTION rateme_access.ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
    SELECT rateme_access.ctx('scope') = 'readiness'
       AND pg_has_role(current_user, 'rateme_runtime', 'USAGE')
       AND NOT has_column_privilege('public.platform_admins','password_hash','SELECT')
       AND NOT has_column_privilege('public.users','password_hash','SELECT')
       AND NOT has_table_privilege('public.subscription_payment_operations','UPDATE')
       AND NOT has_table_privilege('public.subscription_payment_operations','DELETE')
       AND NOT has_table_privilege('public.platform_activity_logs','UPDATE')
       AND NOT has_table_privilege('public.platform_activity_logs','DELETE')
       AND EXISTS (SELECT FROM rateme_access.canary WHERE id = 1)
       AND has_function_privilege('rateme_access.admin_credentials()', 'EXECUTE')
       AND has_function_privilege('rateme_access.restaurant_credentials()', 'EXECUTE')
       AND NOT EXISTS (
         SELECT FROM (VALUES
            ('restaurants', 'SELECT', 'rateme_select'),
            ('restaurants', 'INSERT', 'rateme_insert'),
            ('restaurants', 'UPDATE', 'rateme_update'),
            ('users', 'SELECT', 'rateme_select'),
            ('users', 'INSERT', 'rateme_insert'),
            ('platform_admins', 'SELECT', 'rateme_select'),
            ('branches', 'SELECT', 'rateme_select'),
            ('branches', 'INSERT', 'rateme_insert'),
            ('branches', 'UPDATE', 'rateme_update'),
            ('branches', 'DELETE', 'rateme_delete'),
            ('products', 'SELECT', 'rateme_select'),
            ('products', 'INSERT', 'rateme_insert'),
            ('products', 'UPDATE', 'rateme_update'),
            ('products', 'DELETE', 'rateme_delete'),
            ('reviews', 'SELECT', 'rateme_select'),
            ('reviews', 'INSERT', 'rateme_insert'),
            ('plans', 'SELECT', 'rateme_select'),
            ('plans', 'UPDATE', 'rateme_update'),
            ('plan_features', 'SELECT', 'rateme_select'),
            ('plan_features', 'INSERT', 'rateme_insert'),
            ('plan_features', 'UPDATE', 'rateme_update'),
            ('platform_settings', 'SELECT', 'rateme_select'),
            ('platform_settings', 'INSERT', 'rateme_insert'),
            ('platform_settings', 'UPDATE', 'rateme_update'),
            ('subscriptions', 'SELECT', 'rateme_select'),
            ('subscriptions', 'INSERT', 'rateme_insert'),
            ('subscriptions', 'UPDATE', 'rateme_update'),
            ('subscription_payment_operations', 'SELECT', 'rateme_select'),
            ('subscription_payment_operations', 'INSERT', 'rateme_insert'),
            ('platform_activity_logs', 'SELECT', 'rateme_select'),
            ('platform_activity_logs', 'INSERT', 'rateme_insert')
         ) AS required(table_name, operation, policy)
         WHERE NOT row_security_active(('public.' || table_name)::regclass)
            OR NOT EXISTS (
              SELECT FROM pg_policies
              WHERE schemaname = 'public' AND tablename = required.table_name
                AND policyname = required.policy AND 'rateme_runtime' = ANY(roles)
            )
            OR NOT CASE WHEN operation = 'UPDATE' OR table_name IN ('users','platform_admins')
                        THEN has_any_column_privilege('public.' || table_name, operation)
                        ELSE has_table_privilege('public.' || table_name, operation)
                   END
       )
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rateme_access FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rateme_access.ctx(text), rateme_access.uuid_setting(text), rateme_access.admin_credentials(),
    rateme_access.restaurant_credentials(), rateme_access.is_admin(), rateme_access.ready() TO rateme_runtime;
INSERT INTO public.rateme_schema_migrations (version) VALUES ('002_runtime_rls') ON CONFLICT DO NOTHING;
COMMIT;
