ALTER TABLE orders DROP CONSTRAINT orders_status_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','submitted','preparing','ready','hold','verified','assigned','picked_up','out','arrived','delivered'));
-- statement
ALTER TABLE orders DROP CONSTRAINT orders_acceptance_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_acceptance_check CHECK((status IN ('draft','submitted') AND accepted_by IS NULL AND accepted_at IS NULL) OR (status NOT IN ('draft','submitted') AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL));
-- statement
ALTER TABLE order_dispatch_assignments ADD COLUMN trip_started_at timestamptz, ADD COLUMN arrived_at timestamptz, ADD COLUMN delivered_at timestamptz, ADD COLUMN receiver_name text;
-- statement
ALTER TABLE order_dispatch_assignments ADD CONSTRAINT delivery_progress_check CHECK((trip_started_at IS NULL OR (custody_at IS NOT NULL AND trip_started_at>=custody_at)) AND (arrived_at IS NULL OR (trip_started_at IS NOT NULL AND arrived_at>=trip_started_at)) AND ((delivered_at IS NULL AND receiver_name IS NULL) OR (delivered_at IS NOT NULL AND arrived_at IS NOT NULL AND delivered_at>=arrived_at AND receiver_name IS NOT NULL AND length(trim(receiver_name)) BETWEEN 1 AND 120)));
