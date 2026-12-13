CREATE SEQUENCE invoice_document_seq;
-- statement
CREATE SEQUENCE packing_document_seq;
-- statement
CREATE TABLE order_documents(
 order_id uuid PRIMARY KEY REFERENCES orders(id),
 invoice_number text NOT NULL UNIQUE DEFAULT ('INV-'||to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY')||'-'||lpad(nextval('invoice_document_seq')::text,6,'0')),
 packing_number text NOT NULL UNIQUE DEFAULT ('PK-'||to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY')||'-'||lpad(nextval('packing_document_seq')::text,6,'0')),
 issued_at timestamptz NOT NULL DEFAULT now(),issued_revision integer NOT NULL CHECK(issued_revision>0)
);
-- statement
INSERT INTO order_documents(order_id,issued_revision)
SELECT o.id,o.revision FROM orders o WHERE EXISTS(SELECT 1 FROM order_packing_checks c WHERE c.order_id=o.id AND c.revision=o.revision AND c.verified_at IS NOT NULL AND c.invalidated_at IS NULL)
ORDER BY o.created_at,o.id;
