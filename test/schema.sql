CREATE TABLE platform_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamp NOT NULL DEFAULT now(),
    trial_days integer
);
CREATE TABLE plans (id uuid PRIMARY KEY);
CREATE TABLE subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id uuid NOT NULL,
    plan_id uuid NOT NULL REFERENCES plans,
    status text,
    payment_status text,
    payment_reference text,
    starts_at timestamp,
    ends_at timestamp,
    trial_ends_at timestamp
);
CREATE UNIQUE INDEX one_active_subscription_per_restaurant
    ON subscriptions (restaurant_id) WHERE status IN ('active', 'trial');
CREATE TABLE platform_activity_logs (
    admin_id uuid, restaurant_id uuid, action text, old_value jsonb, new_value jsonb
);
CREATE TABLE branches (id uuid PRIMARY KEY, restaurant_id uuid NOT NULL, is_active boolean DEFAULT true);
CREATE TABLE products (id uuid PRIMARY KEY, restaurant_id uuid NOT NULL, is_visible boolean DEFAULT true);
CREATE TABLE reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id uuid REFERENCES products,
    branch_id uuid REFERENCES branches,
    rating integer NOT NULL,
    taste_rating integer,
    presentation_rating integer,
    price_rating integer,
    customer_name text,
    comment text,
    visit_date date
);
