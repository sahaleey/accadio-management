ALTER TABLE orders DROP CONSTRAINT orders_status_check;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK(status IN ('draft','submitted','preparing','ready'));
-- statement
ALTER TABLE orders ADD COLUMN accepted_by uuid REFERENCES users(id), ADD COLUMN accepted_at timestamptz;
-- statement
ALTER TABLE orders ADD CONSTRAINT orders_acceptance_check CHECK((status IN ('draft','submitted') AND accepted_by IS NULL AND accepted_at IS NULL) OR (status IN ('preparing','ready') AND accepted_by IS NOT NULL AND accepted_at IS NOT NULL));
-- statement
ALTER TABLE order_lines ADD CONSTRAINT order_lines_parent_id UNIQUE(order_id,id);
-- statement
CREATE TABLE order_production_lines (
 line_id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
 FOREIGN KEY(order_id,line_id) REFERENCES order_lines(order_id,id),
 state text NOT NULL DEFAULT 'unassigned' CHECK(state IN ('unassigned','assigned','in_progress','released')),
 assignee_id uuid REFERENCES users(id), assigned_by uuid REFERENCES users(id), assigned_at timestamptz,
 batch text NOT NULL DEFAULT '', ingredients text NOT NULL DEFAULT '',
 recorded_by uuid REFERENCES users(id), recorded_at timestamptz,
 maker_id uuid REFERENCES users(id), released_at timestamptz, released_revision integer,
 specification_checked boolean NOT NULL DEFAULT false, inscription_checked boolean NOT NULL DEFAULT false, finish_checked boolean NOT NULL DEFAULT false,
 CHECK((state='unassigned' AND assignee_id IS NULL AND assigned_by IS NULL AND assigned_at IS NULL) OR (state<>'unassigned' AND assignee_id IS NOT NULL AND assigned_by IS NOT NULL AND assigned_at IS NOT NULL)),
 CHECK((recorded_by IS NULL)=(recorded_at IS NULL)),
 CHECK((state='released' AND maker_id=assignee_id AND maker_id IS NOT NULL AND released_at IS NOT NULL AND released_revision IS NOT NULL AND released_revision>=1 AND length(trim(batch))>0 AND length(trim(ingredients))>0 AND specification_checked AND inscription_checked AND finish_checked) OR (state<>'released' AND maker_id IS NULL AND released_at IS NULL AND released_revision IS NULL AND NOT specification_checked AND NOT inscription_checked AND NOT finish_checked))
);
-- statement
CREATE INDEX order_production_parent ON order_production_lines(order_id);
-- statement
CREATE INDEX order_production_assignee ON order_production_lines(assignee_id,state,order_id);
