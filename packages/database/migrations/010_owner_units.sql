ALTER TABLE roles DROP CONSTRAINT roles_id_check;
-- statement
ALTER TABLE roles ADD CHECK (id IN ('owner','admin','packing','production','rider'));
-- statement
INSERT INTO roles VALUES ('owner','Owner');
-- statement
INSERT INTO role_permissions SELECT 'owner',code FROM permissions WHERE code NOT IN ('production.record','delivery.own');
-- statement
ALTER TABLE users ADD COLUMN admin_brand_id uuid REFERENCES brands(id);
-- statement
UPDATE users u SET admin_brand_id=(SELECT min(s.brand_id::text)::uuid FROM user_scopes s WHERE s.user_id=u.id) WHERE u.role_id='admin' AND (SELECT count(DISTINCT s.brand_id) FROM user_scopes s WHERE s.user_id=u.id)=1;
-- statement
CREATE VIEW effective_user_scopes AS
SELECT s.user_id,s.brand_id,s.branch_id FROM user_scopes s JOIN users u ON u.id=s.user_id
JOIN brand_branches bb ON bb.brand_id=s.brand_id AND bb.branch_id=s.branch_id JOIN brands b ON b.id=s.brand_id JOIN branches r ON r.id=s.branch_id
WHERE bb.active AND b.active AND r.active AND (u.role_id NOT IN ('owner','admin') OR (u.role_id='admin' AND u.admin_brand_id=s.brand_id))
UNION ALL
SELECT u.id,bb.brand_id,bb.branch_id FROM users u CROSS JOIN brand_branches bb WHERE u.role_id='owner';
-- statement
UPDATE sessions SET revoked_at=now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE role_id='admin');
