ALTER TABLE orders DROP CONSTRAINT orders_status_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','submitted','preparing','ready','hold','verified'));
-- statement
ALTER TABLE orders DROP CONSTRAINT orders_acceptance_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_acceptance_check CHECK((status IN ('draft','submitted') AND accepted_by IS NULL AND accepted_at IS NULL) OR (status IN ('preparing','ready','hold','verified') AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL));
-- statement
CREATE TABLE order_packing_checks (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), revision integer NOT NULL CHECK(revision>=1),
 checked_by uuid NOT NULL REFERENCES users(id), checked_at timestamptz NOT NULL DEFAULT now(),
 specification_checked boolean NOT NULL CHECK(specification_checked), inscription_checked boolean NOT NULL CHECK(inscription_checked), packaging_checked boolean NOT NULL CHECK(packaging_checked), batches_checked boolean NOT NULL CHECK(batches_checked),
 verified_by uuid REFERENCES users(id), verified_at timestamptz,
 invalidated_by uuid REFERENCES users(id), invalidated_at timestamptz, invalidation_reason text,
 CHECK((verified_by IS NULL AND verified_at IS NULL) OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verified_by<>checked_by)),
 CHECK((invalidated_by IS NULL AND invalidated_at IS NULL AND invalidation_reason IS NULL) OR (invalidated_by IS NOT NULL AND invalidated_at IS NOT NULL AND length(trim(invalidation_reason))>0))
);
-- statement
CREATE UNIQUE INDEX order_packing_current ON order_packing_checks(order_id) WHERE invalidated_at IS NULL;
-- statement
CREATE INDEX order_packing_history ON order_packing_checks(order_id,checked_at);
-- statement
ALTER TABLE orders ADD COLUMN packing_hold_reason text, ADD COLUMN packing_held_by uuid REFERENCES users(id), ADD COLUMN packing_held_at timestamptz;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_hold_check CHECK((status='hold' AND length(trim(packing_hold_reason))>0 AND packing_hold_reason IS NOT NULL AND packing_held_by IS NOT NULL AND packing_held_at IS NOT NULL) OR (status<>'hold' AND packing_hold_reason IS NULL AND packing_held_by IS NULL AND packing_held_at IS NULL));
