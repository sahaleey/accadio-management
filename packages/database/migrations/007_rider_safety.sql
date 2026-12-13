CREATE TABLE rider_shifts(id uuid PRIMARY KEY,rider_id uuid NOT NULL REFERENCES users(id),session_id uuid NOT NULL REFERENCES sessions(id),started_at timestamptz NOT NULL DEFAULT now(),ended_at timestamptz);
-- statement
CREATE UNIQUE INDEX rider_shift_active ON rider_shifts(rider_id) WHERE ended_at IS NULL;
-- statement
CREATE TABLE rider_positions(id uuid PRIMARY KEY,shift_id uuid NOT NULL REFERENCES rider_shifts(id),latitude double precision NOT NULL CHECK(latitude BETWEEN -90 AND 90),longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),accuracy double precision NOT NULL CHECK(accuracy BETWEEN 0 AND 100000),heading double precision CHECK(heading BETWEEN 0 AND 360),observed_at timestamptz NOT NULL,received_at timestamptz NOT NULL DEFAULT now());
-- statement
CREATE INDEX rider_positions_recent ON rider_positions(shift_id,received_at DESC);
-- statement
CREATE TABLE delivery_codes(id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),assignment_id uuid NOT NULL REFERENCES order_dispatch_assignments(id),revision integer NOT NULL,phone text NOT NULL,code_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),consumed_at timestamptz,invalidated_at timestamptz);
-- statement
CREATE UNIQUE INDEX delivery_code_current ON delivery_codes(order_id) WHERE consumed_at IS NULL AND invalidated_at IS NULL;
-- statement
CREATE TABLE local_sms_inbox(code_id uuid PRIMARY KEY REFERENCES delivery_codes(id) ON DELETE CASCADE,body text NOT NULL);
