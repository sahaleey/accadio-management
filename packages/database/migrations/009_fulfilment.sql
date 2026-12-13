ALTER TABLE orders DROP CONSTRAINT orders_status_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','submitted','preparing','ready','hold','verified','assigned','picked_up','out','arrived','delivered','failed','return_pending','returned','completed'));
-- statement
ALTER TABLE orders ADD COLUMN completed_by uuid REFERENCES users(id), ADD COLUMN completed_at timestamptz;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_completion_check CHECK((status='completed' AND completed_by IS NOT NULL AND completed_at IS NOT NULL) OR (status<>'completed' AND completed_by IS NULL AND completed_at IS NULL));
-- statement
CREATE TABLE order_handovers (
 order_id uuid PRIMARY KEY REFERENCES orders(id),revision integer NOT NULL CHECK(revision>=1),type text NOT NULL CHECK(type IN ('pickup','branch')),
 packing_check_id uuid NOT NULL REFERENCES order_packing_checks(id),receiver_name text NOT NULL CHECK(length(trim(receiver_name)) BETWEEN 1 AND 120),
 receiver_capacity text NOT NULL CHECK(receiver_capacity IN ('customer','authorized_person','branch_staff')),notes text NOT NULL DEFAULT '' CHECK(length(notes)<=500),
 recorded_by uuid NOT NULL REFERENCES users(id),occurred_at timestamptz NOT NULL DEFAULT now(),
 items_checked boolean NOT NULL CHECK(items_checked),packaging_checked boolean NOT NULL CHECK(packaging_checked),receiver_confirmed boolean NOT NULL CHECK(receiver_confirmed),
 CHECK((type='branch' AND receiver_capacity='branch_staff') OR (type='pickup' AND receiver_capacity IN ('customer','authorized_person')))
);
