CREATE SEQUENCE order_reference_seq;
-- statement
CREATE TABLE orders (
 id uuid PRIMARY KEY, number text NOT NULL UNIQUE, order_sequence bigint NOT NULL UNIQUE,
 brand_id uuid NOT NULL REFERENCES brands(id), booking_branch_id uuid NOT NULL, fulfilment_branch_id uuid NOT NULL,
 FOREIGN KEY(brand_id,booking_branch_id) REFERENCES brand_branches(brand_id,branch_id), FOREIGN KEY(brand_id,fulfilment_branch_id) REFERENCES brand_branches(brand_id,branch_id),
 type text NOT NULL CHECK(type IN ('delivery','pickup','branch')), status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted')),
 customer_name text NOT NULL DEFAULT '', customer_phone text NOT NULL DEFAULT '', recipient_name text NOT NULL DEFAULT '', recipient_phone text NOT NULL DEFAULT '', delivery_address text NOT NULL DEFAULT '', landmark text NOT NULL DEFAULT '', production_notes text NOT NULL DEFAULT '', delivery_notes text NOT NULL DEFAULT '', internal_notes text NOT NULL DEFAULT '',
 due_date date, due_time text CHECK(due_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'), due_at timestamptz, business_timezone text NOT NULL DEFAULT 'Asia/Kolkata', design_order boolean NOT NULL DEFAULT false, bulk_order boolean NOT NULL DEFAULT false,
 delivery_charge_paise bigint NOT NULL DEFAULT 0 CHECK(delivery_charge_paise BETWEEN 0 AND 10000000), discount_paise bigint NOT NULL DEFAULT 0 CHECK(discount_paise BETWEEN 0 AND 50000000), revision integer NOT NULL DEFAULT 1 CHECK(revision>=1), version integer NOT NULL DEFAULT 1 CHECK(version>=1),
 created_by uuid NOT NULL REFERENCES users(id), updated_by uuid NOT NULL REFERENCES users(id), submitted_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz,
 CHECK(status='draft' OR (due_at IS NOT NULL AND submitted_by IS NOT NULL AND submitted_at IS NOT NULL))
);
-- statement
CREATE INDEX orders_scope_due ON orders(brand_id,booking_branch_id,fulfilment_branch_id,due_at,id);
-- statement
CREATE INDEX orders_status_due ON orders(status,due_at,id);
-- statement
CREATE TABLE order_lines (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), position integer NOT NULL CHECK(position BETWEEN 0 AND 11), flavour text NOT NULL DEFAULT '', weight_label text NOT NULL DEFAULT '', quantity integer CHECK(quantity BETWEEN 1 AND 500), unit_price_paise bigint CHECK(unit_price_paise BETWEEN 0 AND 100000000), shape text NOT NULL DEFAULT '', design_notes text NOT NULL DEFAULT '', inscription text NOT NULL DEFAULT '', accessories text NOT NULL DEFAULT '', packaging text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(order_id,position) DEFERRABLE INITIALLY DEFERRED
);
-- statement
CREATE INDEX order_lines_parent ON order_lines(order_id);
-- statement
CREATE TABLE order_revisions (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), revision integer NOT NULL, snapshot jsonb NOT NULL, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), reason text NOT NULL, UNIQUE(order_id,revision));
-- statement
CREATE TABLE order_events (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), actor_id uuid NOT NULL REFERENCES users(id), action text NOT NULL, revision integer NOT NULL, resulting_version integer NOT NULL, note text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}', occurred_at timestamptz NOT NULL DEFAULT now());
-- statement
CREATE INDEX order_events_parent ON order_events(order_id,occurred_at,id);
-- statement
CREATE TABLE order_commands (actor_id uuid NOT NULL REFERENCES users(id), request_id uuid NOT NULL, command text NOT NULL, order_id uuid NOT NULL REFERENCES orders(id) DEFERRABLE INITIALLY DEFERRED, normalized_payload_hash text NOT NULL, resulting_version integer, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor_id,request_id));
-- statement
CREATE TABLE order_receipts (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), method text NOT NULL CHECK(method IN ('cash','upi','bank','card','prepaid')), amount_paise bigint NOT NULL CHECK(amount_paise BETWEEN 1 AND 600010000000), reference text NOT NULL,
 reported_by uuid NOT NULL REFERENCES users(id), reported_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','rejected')), reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz, rejection_reason text,
 CHECK(reviewed_by IS NULL OR reviewed_by<>reported_by), CHECK((status='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND rejection_reason IS NULL) OR (status='verified' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND rejection_reason IS NULL) OR (status='rejected' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND length(rejection_reason)>0))
);
-- statement
CREATE UNIQUE INDEX order_receipts_reference ON order_receipts(method,reference) WHERE method<>'cash';
-- statement
CREATE INDEX order_receipts_parent ON order_receipts(order_id,status);
-- statement
CREATE TABLE order_assets (id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), line_id uuid REFERENCES order_lines(id) ON DELETE SET NULL, kind text NOT NULL DEFAULT 'design' CHECK(kind='design'), storage_key text NOT NULL UNIQUE, mime text NOT NULL CHECK(mime='image/webp'), byte_size integer NOT NULL CHECK(byte_size>0), uploaded_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz);
-- statement
CREATE INDEX order_assets_parent ON order_assets(order_id);
-- statement
INSERT INTO permissions(code,description) VALUES('orders.read','Read authorized order specifications');
-- statement
INSERT INTO role_permissions VALUES('admin','orders.read'),('packing','orders.read'),('production','orders.read');
