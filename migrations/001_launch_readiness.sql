BEGIN;

ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS device_token uuid;
ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS idempotency_key uuid;
ALTER TABLE public.reviews ADD COLUMN review_day date;

CREATE UNIQUE INDEX IF NOT EXISTS reviews_idempotency_key_unique
    ON public.reviews (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX reviews_product_browser_day_unique
    ON public.reviews (product_id, device_token, review_day);

-- Keep historical rows with unknown submission timezone and browser identity intact.
CREATE FUNCTION public.set_review_day() RETURNS trigger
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

CREATE TRIGGER reviews_set_day
    BEFORE INSERT OR UPDATE OF product_id, device_token, idempotency_key, review_day
    ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.set_review_day();

CREATE TABLE public.subscription_payment_operations (
    payment_reference text PRIMARY KEY,
    subscription_id uuid NOT NULL REFERENCES public.subscriptions(id),
    action text NOT NULL CHECK (action IN ('confirm', 'renew')),
    plan_id uuid NOT NULL REFERENCES public.plans(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.subscription_payment_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ALTER COLUMN trial_days SET DEFAULT 14;
COMMIT;
