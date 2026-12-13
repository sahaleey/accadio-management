ALTER TABLE branches ADD COLUMN kind text NOT NULL DEFAULT 'branch' CHECK(kind IN ('branch','factory'));
-- statement
UPDATE branches SET kind='factory',name='ACCADIO Factory' WHERE id=(SELECT branch_id FROM business_context);
-- statement
INSERT INTO brands(id,code,name,active) VALUES('bc000000-0000-4000-8000-000000000001','caramello','Caramello',true),('bc000000-0000-4000-8000-000000000002','lavanya','Lavanya',true) ON CONFLICT(code) DO UPDATE SET active=true;
-- statement
INSERT INTO branches(id,code,name,kind) VALUES('bc000000-0000-4000-8000-000000000011','accadio-orders','ACCADIO','branch'),('bc000000-0000-4000-8000-000000000012','caramello-orders','Caramello','branch'),('bc000000-0000-4000-8000-000000000013','lavanya-orders','Lavanya','branch');
-- statement
CREATE TABLE receiving_branches(brand_id uuid PRIMARY KEY REFERENCES brands(id),branch_id uuid NOT NULL UNIQUE REFERENCES branches(id),factory_id uuid NOT NULL REFERENCES branches(id));
-- statement
INSERT INTO receiving_branches SELECT b.id,r.id,c.branch_id FROM brands b JOIN branches r ON r.code=b.code||'-orders' CROSS JOIN business_context c WHERE b.code IN ('accadio','caramello','lavanya');
-- statement
INSERT INTO brand_branches SELECT brand_id,branch_id,true FROM receiving_branches ON CONFLICT(brand_id,branch_id) DO UPDATE SET active=true;
-- statement
INSERT INTO brand_branches SELECT brand_id,factory_id,true FROM receiving_branches ON CONFLICT(brand_id,branch_id) DO UPDATE SET active=true;
-- statement
ALTER TABLE users ADD COLUMN workplace_id uuid REFERENCES branches(id);
-- statement
UPDATE users SET workplace_id=(SELECT branch_id FROM business_context);
-- statement
UPDATE users u SET workplace_id=r.branch_id,retired_unit_account=false,status=CASE WHEN EXISTS(SELECT 1 FROM credentials c WHERE c.user_id=u.id AND c.password_hash IS NOT NULL) THEN 'active' ELSE 'pending_setup' END FROM receiving_branches r JOIN brands b ON b.id=r.brand_id WHERE u.username_normalized=b.code||'.admin' AND u.role_id='admin';
-- statement
CREATE OR REPLACE VIEW effective_user_scopes AS SELECT u.id AS user_id,r.brand_id,s.branch_id FROM users u CROSS JOIN receiving_branches r CROSS JOIN LATERAL(VALUES(r.branch_id),(r.factory_id)) s(branch_id) WHERE u.role_id='owner' OR u.workplace_id IN (r.branch_id,r.factory_id);
-- statement
UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL;

-- statement
UPDATE brands SET name=CASE code WHEN 'caramello' THEN 'Caramello' ELSE 'Lavanya' END WHERE code IN ('caramello','lavanya');
