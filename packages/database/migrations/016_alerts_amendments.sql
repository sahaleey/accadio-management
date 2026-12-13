ALTER TABLE orders ADD COLUMN pending_ack_revision integer CHECK(pending_ack_revision IS NULL OR pending_ack_revision>=1);
-- statement
CREATE TABLE order_amendments(
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), line_id uuid NOT NULL REFERENCES order_lines(id),
 revision integer NOT NULL CHECK(revision>=2), old_inscription text NOT NULL, new_inscription text NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 220), changed_by uuid NOT NULL REFERENCES users(id), changed_at timestamptz NOT NULL DEFAULT now(),
 acknowledged_by uuid REFERENCES users(id), acknowledged_at timestamptz,
 UNIQUE(order_id,revision), CHECK((acknowledged_by IS NULL)=(acknowledged_at IS NULL))
);
-- statement
CREATE TABLE order_alert_acknowledgements(
 user_id uuid NOT NULL REFERENCES users(id), alert_id text NOT NULL CHECK(length(alert_id)<=160),
 order_id uuid NOT NULL REFERENCES orders(id), acknowledged_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,alert_id)
);
-- statement
CREATE INDEX order_amendments_parent ON order_amendments(order_id,revision);
