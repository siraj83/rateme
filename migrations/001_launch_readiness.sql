BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('rateme.schema_migrations'));

CREATE TABLE IF NOT EXISTS public.rateme_schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.rateme_schema_migrations ENABLE ROW LEVEL SECURITY;

DO $migration$
BEGIN
    IF EXISTS (SELECT 1 FROM public.rateme_schema_migrations WHERE version = '001_launch_readiness') THEN
        RETURN;
    END IF;

    ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS trial_days integer;
    ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS trial_ends_at timestamp without time zone;

    ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS device_token uuid;
    ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS idempotency_key uuid;
    ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS review_day date;

    -- IF NOT EXISTS matches names only. Refuse incompatible same-name indexes or columns.
    IF EXISTS (
        SELECT 1 FROM (VALUES
            ('public.reviews'::regclass, 'device_token', 'uuid'::regtype),
            ('public.reviews'::regclass, 'idempotency_key', 'uuid'::regtype),
            ('public.reviews'::regclass, 'review_day', 'date'::regtype),
            ('public.platform_settings'::regclass, 'trial_days', 'integer'::regtype),
            ('public.subscriptions'::regclass, 'trial_ends_at', 'timestamp without time zone'::regtype)
        ) AS expected(relation, name, type)
        JOIN pg_attribute a ON a.attrelid = expected.relation AND a.attname = expected.name AND NOT a.attisdropped
        WHERE a.atttypid <> expected.type
    ) THEN
        RAISE EXCEPTION 'Incompatible column type for launch readiness migration';
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS reviews_idempotency_key_unique
        ON public.reviews (idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS reviews_product_browser_day_unique
        ON public.reviews (product_id, device_token, review_day);

    IF (
        SELECT count(*) FROM pg_index i
        WHERE i.indrelid = 'public.reviews'::regclass AND i.indisvalid AND i.indisready AND i.indisunique
          AND (
              (i.indexrelid = 'public.reviews_idempotency_key_unique'::regclass
               AND pg_get_indexdef(i.indexrelid, 1, false) = 'idempotency_key'
               AND i.indnatts = 1
               AND pg_get_expr(i.indpred, i.indrelid) = '(idempotency_key IS NOT NULL)')
              OR
              (i.indexrelid = 'public.reviews_product_browser_day_unique'::regclass
               AND pg_get_indexdef(i.indexrelid, 1, false) = 'product_id'
               AND pg_get_indexdef(i.indexrelid, 2, false) = 'device_token'
               AND pg_get_indexdef(i.indexrelid, 3, false) = 'review_day'
               AND i.indnatts = 3 AND i.indpred IS NULL)
          )
    ) <> 2 THEN
        RAISE EXCEPTION 'Incompatible review uniqueness index';
    END IF;

    -- Keep historical rows with unknown submission timezone and browser identity intact.
    CREATE OR REPLACE FUNCTION public.set_review_day() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
        IF NEW.product_id IS NULL OR NEW.device_token IS NULL OR NEW.idempotency_key IS NULL THEN
            RAISE EXCEPTION 'Review product, browser and request identifiers are required'
                USING ERRCODE = '23502';
        END IF;
        IF TG_OP = 'INSERT' OR OLD.review_day IS NULL THEN
            NEW.review_day := (statement_timestamp() AT TIME ZONE 'Africa/Tripoli')::date;
        ELSE
            NEW.review_day := OLD.review_day;
        END IF;
        RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS reviews_set_day ON public.reviews;
    CREATE TRIGGER reviews_set_day
        BEFORE INSERT OR UPDATE OF product_id, device_token, idempotency_key, review_day
        ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.set_review_day();

    CREATE TABLE IF NOT EXISTS public.subscription_payment_operations (
        payment_reference text PRIMARY KEY,
        subscription_id uuid NOT NULL REFERENCES public.subscriptions(id),
        action text NOT NULL CHECK (action IN ('confirm', 'renew')),
        plan_id uuid NOT NULL REFERENCES public.plans(id),
        created_at timestamptz NOT NULL DEFAULT now()
    );

    ALTER TABLE public.subscription_payment_operations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.platform_settings ALTER COLUMN trial_days SET DEFAULT 14;
    INSERT INTO public.rateme_schema_migrations (version) VALUES ('001_launch_readiness');
END;
$migration$;
COMMIT;
