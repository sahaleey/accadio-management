CREATE TABLE rider_cash_proposals(
 id uuid PRIMARY KEY,collection_id uuid NOT NULL REFERENCES rider_collections(id),rider_id uuid NOT NULL REFERENCES users(id),
 amount_paise bigint NOT NULL CHECK(amount_paise BETWEEN 1 AND 600010000000),notes text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','rejected','cancelled')),version integer NOT NULL DEFAULT 1 CHECK(version>=1),
 requested_at timestamptz NOT NULL DEFAULT now(),reviewed_by uuid REFERENCES users(id),reviewed_at timestamptz,
 received_paise bigint,review_notes text,settlement_id uuid UNIQUE REFERENCES rider_cash_settlements(id),
 request_id uuid NOT NULL,payload_hash text NOT NULL,UNIQUE(rider_id,request_id),
 CHECK((status='pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND received_paise IS NULL AND review_notes IS NULL AND settlement_id IS NULL)
 OR(status='confirmed' AND reviewed_by IS NOT NULL AND reviewed_by<>rider_id AND reviewed_at IS NOT NULL AND received_paise IS NOT NULL AND received_paise>0 AND received_paise<=amount_paise AND review_notes IS NOT NULL AND settlement_id IS NOT NULL)
 OR(status='rejected' AND reviewed_by IS NOT NULL AND reviewed_by<>rider_id AND reviewed_at IS NOT NULL AND received_paise IS NULL AND review_notes IS NOT NULL AND length(trim(review_notes))>0 AND settlement_id IS NULL)
 OR(status='cancelled' AND reviewed_by IS NOT NULL AND reviewed_by=rider_id AND reviewed_at IS NOT NULL AND received_paise IS NULL AND review_notes IS NOT NULL AND length(trim(review_notes))>0 AND settlement_id IS NULL))
);
-- statement
CREATE INDEX rider_cash_proposals_collection ON rider_cash_proposals(collection_id,status);
-- statement
CREATE TABLE rider_cash_proposal_commands(actor_id uuid NOT NULL REFERENCES users(id),request_id uuid NOT NULL,proposal_id uuid NOT NULL REFERENCES rider_cash_proposals(id),payload_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id));
