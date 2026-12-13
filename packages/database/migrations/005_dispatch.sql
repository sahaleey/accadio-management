ALTER TABLE orders DROP CONSTRAINT orders_status_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','submitted','preparing','ready','hold','verified','assigned','picked_up'));
-- statement
ALTER TABLE orders DROP CONSTRAINT orders_acceptance_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_acceptance_check CHECK((status IN ('draft','submitted') AND accepted_by IS NULL AND accepted_at IS NULL) OR (status IN ('preparing','ready','hold','verified','assigned','picked_up') AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL));
-- statement
CREATE TABLE order_dispatch_assignments (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), rider_id uuid NOT NULL REFERENCES users(id), assigned_by uuid NOT NULL REFERENCES users(id), assigned_at timestamptz NOT NULL DEFAULT now(),
 revision integer NOT NULL CHECK(revision>=1), packing_check_id uuid NOT NULL REFERENCES order_packing_checks(id), vehicle text NOT NULL CHECK(length(trim(vehicle)) BETWEEN 1 AND 100),
 collectible_paise bigint NOT NULL CHECK(collectible_paise>=0), recipient_checked boolean NOT NULL CHECK(recipient_checked), transport_checked boolean NOT NULL CHECK(transport_checked),
 custody_by uuid REFERENCES users(id), custody_at timestamptz, received_from text,
 ended_by uuid REFERENCES users(id), ended_at timestamptz, end_reason text,
 CHECK((custody_by IS NULL AND custody_at IS NULL AND received_from IS NULL) OR (custody_by IS NOT NULL AND custody_by=rider_id AND custody_at IS NOT NULL AND received_from IS NOT NULL AND length(trim(received_from)) BETWEEN 1 AND 120)),
 CHECK((ended_by IS NULL AND ended_at IS NULL AND end_reason IS NULL) OR (ended_by IS NOT NULL AND ended_at IS NOT NULL AND end_reason IS NOT NULL AND length(trim(end_reason))>0 AND custody_by IS NULL AND custody_at IS NULL))
);
-- statement
CREATE UNIQUE INDEX order_dispatch_current ON order_dispatch_assignments(order_id) WHERE ended_at IS NULL;
-- statement
CREATE INDEX order_dispatch_rider ON order_dispatch_assignments(rider_id,order_id) WHERE ended_at IS NULL;
