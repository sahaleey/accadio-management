CREATE TABLE rider_collections (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), assignment_id uuid NOT NULL REFERENCES order_dispatch_assignments(id),
 rider_id uuid NOT NULL REFERENCES users(id), receipt_id uuid NOT NULL UNIQUE REFERENCES order_receipts(id),
 request_id uuid NOT NULL, payload_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(rider_id,request_id)
);
-- statement
CREATE INDEX rider_collections_order ON rider_collections(order_id);
-- statement
CREATE TABLE rider_cash_settlements (
 id uuid PRIMARY KEY, collection_id uuid NOT NULL REFERENCES rider_collections(id), received_by uuid NOT NULL REFERENCES users(id),
 amount_paise bigint NOT NULL CHECK(amount_paise BETWEEN 1 AND 600010000000), notes text NOT NULL DEFAULT '',
 request_id uuid NOT NULL, payload_hash text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), UNIQUE(received_by,request_id)
);
-- statement
CREATE INDEX rider_cash_settlements_collection ON rider_cash_settlements(collection_id);
