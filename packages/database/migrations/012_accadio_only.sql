-- ACCADIO is one business. Keep legacy identifiers solely to preserve existing foreign keys and history.
INSERT INTO brands(id,code,name) SELECT 'ac000000-0000-4000-8000-000000000001','accadio','ACCADIO' WHERE NOT EXISTS(SELECT 1 FROM brands WHERE code='accadio');
-- statement
INSERT INTO branches(id,code,name) SELECT 'ac000000-0000-4000-8000-000000000002','accadio-internal','ACCADIO' WHERE NOT EXISTS(SELECT 1 FROM brand_branches bb JOIN brands b ON b.id=bb.brand_id WHERE b.code='accadio');
-- statement
CREATE TABLE business_context(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),brand_id uuid NOT NULL REFERENCES brands(id),branch_id uuid NOT NULL REFERENCES branches(id),FOREIGN KEY(brand_id,branch_id) REFERENCES brand_branches(brand_id,branch_id) DEFERRABLE INITIALLY DEFERRED);
-- statement
INSERT INTO business_context(singleton,brand_id,branch_id) SELECT true,b.id,COALESCE((SELECT bb.branch_id FROM brand_branches bb WHERE bb.brand_id=b.id ORDER BY bb.active DESC,bb.branch_id LIMIT 1),(SELECT id FROM branches WHERE code='accadio-internal')) FROM brands b WHERE b.code='accadio';
-- statement
INSERT INTO brand_branches(brand_id,branch_id) SELECT brand_id,branch_id FROM business_context ON CONFLICT DO NOTHING;
-- statement
UPDATE brands SET active=(id=(SELECT brand_id FROM business_context));
-- statement
UPDATE brands SET name='ACCADIO' WHERE code='accadio';
-- statement
UPDATE branches SET active=(id=(SELECT branch_id FROM business_context));
-- statement
UPDATE branches SET name='ACCADIO' WHERE id=(SELECT branch_id FROM business_context);
-- statement
UPDATE brand_branches SET active=(brand_id=(SELECT brand_id FROM business_context) AND branch_id=(SELECT branch_id FROM business_context));
-- statement
ALTER TABLE users ADD COLUMN retired_unit_account boolean NOT NULL DEFAULT false;
-- statement
UPDATE users SET status='archived',retired_unit_account=true,updated_at=now() WHERE role_id='admin' AND username_normalized IN ('accadio.admin','caramello.admin','lavanya.admin','caramello','lavanya');
-- statement
UPDATE users SET admin_brand_id=NULL;
-- statement
UPDATE roles SET name='Admin' WHERE id='admin';
-- statement
CREATE OR REPLACE VIEW effective_user_scopes AS SELECT u.id AS user_id,c.brand_id,c.branch_id FROM users u CROSS JOIN business_context c;
-- statement
UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL;
-- statement
UPDATE credential_tokens SET consumed_at=now() WHERE consumed_at IS NULL AND user_id IN (SELECT id FROM users WHERE status='archived');
