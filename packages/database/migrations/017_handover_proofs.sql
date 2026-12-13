CREATE TABLE handover_proofs(
 id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),revision integer NOT NULL CHECK(revision>=1),
 kind text NOT NULL CHECK(kind IN ('delivery','counter')),assignment_id uuid REFERENCES order_dispatch_assignments(id),
 storage_key text NOT NULL UNIQUE,mime text NOT NULL CHECK(mime='image/webp'),byte_size integer NOT NULL CHECK(byte_size>0),
 uploaded_by uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),linked_at timestamptz,
 request_id uuid NOT NULL,payload_hash text NOT NULL,UNIQUE(uploaded_by,request_id),
 CHECK((kind='delivery' AND assignment_id IS NOT NULL) OR (kind='counter' AND assignment_id IS NULL))
);
-- statement
CREATE INDEX handover_proofs_parent ON handover_proofs(order_id,revision);
