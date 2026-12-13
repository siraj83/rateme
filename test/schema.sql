-- Production-shaped subset. The older-schema test deliberately omits optional fields.
CREATE TABLE platform_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamp DEFAULT now(),
    trial_days integer DEFAULT 7,
    platform_name text, platform_name_ar text, logo_url text, website text, email text, phone text,
    whatsapp text, address text, currency text, currency_code text, invoice_prefix text,
    invoice_footer text, updated_at timestamp DEFAULT now()
);
CREATE TABLE plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    display_name text,
    price numeric NOT NULL DEFAULT 0,
    max_products integer DEFAULT 20,
    max_reviews integer DEFAULT 500,
    max_branches integer,
    is_active boolean DEFAULT true
);
CREATE TABLE restaurants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    slug text UNIQUE,
    phone varchar(20),
    logo_url text, description text, address text, google_maps_url text,
    created_at timestamp DEFAULT now()
);
CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid REFERENCES restaurants,
    phone varchar(20) NOT NULL UNIQUE,
    email text UNIQUE,
    password_hash text NOT NULL,
    phone_verified boolean DEFAULT false
);
CREATE TABLE subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid REFERENCES restaurants ON DELETE CASCADE,
    plan_id uuid REFERENCES plans,
    status text DEFAULT 'trial',
    payment_status text DEFAULT 'pending',
    payment_reference text,
    starts_at timestamp DEFAULT now(),
    ends_at timestamp,
    trial_ends_at timestamp,
    created_at timestamp DEFAULT now()
);
CREATE UNIQUE INDEX one_active_subscription_per_restaurant
    ON subscriptions (restaurant_id) WHERE status IN ('active', 'trial');
CREATE TABLE platform_activity_logs (
    admin_id uuid,
    restaurant_id uuid REFERENCES restaurants ON DELETE CASCADE,
    action text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    old_value jsonb,
    new_value jsonb
);
CREATE TABLE branches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid REFERENCES restaurants ON DELETE CASCADE,
    name text NOT NULL,
    slug text NOT NULL,
    is_main boolean NOT NULL DEFAULT false,
    is_active boolean DEFAULT true,
    created_at timestamp DEFAULT now(),
    address text, google_maps_url text, updated_at timestamptz DEFAULT now(),
    UNIQUE (restaurant_id, slug)
);
CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid REFERENCES restaurants,
    name text NOT NULL,
    is_visible boolean DEFAULT true, price numeric, image_url text,
    created_at timestamp DEFAULT now()
);
CREATE TABLE reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id uuid REFERENCES products,
    branch_id uuid REFERENCES branches ON DELETE SET NULL,
    rating integer NOT NULL,
    taste_rating integer,
    presentation_rating integer,
    price_rating integer,
    customer_name text,
    comment text,
    visit_date date,
    device_token uuid,
    idempotency_key uuid,
    created_at timestamp DEFAULT now()
);
CREATE UNIQUE INDEX reviews_idempotency_key_unique
    ON reviews (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX reviews_device_cooldown_idx ON reviews (device_token, product_id, branch_id, created_at DESC)
    WHERE device_token IS NOT NULL;

CREATE TABLE platform_admins (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL UNIQUE,
    password_hash text NOT NULL
);
CREATE TABLE plan_features (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id uuid REFERENCES plans,
    feature_key text,
    feature_value text,
    UNIQUE (plan_id, feature_key)
);
