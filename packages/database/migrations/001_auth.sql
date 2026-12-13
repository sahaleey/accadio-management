CREATE TABLE roles (id text PRIMARY KEY CHECK (id IN ('admin','packing','production','rider')), name text NOT NULL);
-- statement
CREATE TABLE permissions (code text PRIMARY KEY, description text NOT NULL);
-- statement
CREATE TABLE role_permissions (role_id text NOT NULL REFERENCES roles(id), permission_code text NOT NULL REFERENCES permissions(code), PRIMARY KEY(role_id,permission_code));
-- statement
CREATE TABLE users (
 id uuid PRIMARY KEY, username text NOT NULL, username_normalized text NOT NULL UNIQUE,
 display_name text NOT NULL, role_id text NOT NULL REFERENCES roles(id),
 status text NOT NULL CHECK(status IN ('pending_setup','active','suspended','archived')),
 created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), last_login_at timestamptz,
 CHECK(username ~ '^[A-Za-z0-9._-]{3,64}$' AND username_normalized=lower(username)), CHECK(length(display_name) BETWEEN 1 AND 120)
);
-- statement
CREATE TABLE credentials (user_id uuid PRIMARY KEY REFERENCES users(id), password_hash text, password_changed_at timestamptz);
-- statement
CREATE TABLE brands (id uuid PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, active boolean NOT NULL DEFAULT true);
-- statement
CREATE TABLE branches (id uuid PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, timezone text NOT NULL DEFAULT 'Asia/Kolkata', active boolean NOT NULL DEFAULT true);
-- statement
CREATE TABLE brand_branches (brand_id uuid REFERENCES brands(id), branch_id uuid REFERENCES branches(id), active boolean NOT NULL DEFAULT true, PRIMARY KEY(brand_id,branch_id));
-- statement
CREATE TABLE user_scopes (user_id uuid REFERENCES users(id), brand_id uuid, branch_id uuid, granted_by uuid REFERENCES users(id), granted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,brand_id,branch_id), FOREIGN KEY(brand_id,branch_id) REFERENCES brand_branches(brand_id,branch_id));
-- statement
CREATE TABLE sessions (id uuid PRIMARY KEY, token_hash text NOT NULL UNIQUE, user_id uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, idle_expires_at timestamptz NOT NULL, last_activity_at timestamptz NOT NULL DEFAULT now(), reauthenticated_at timestamptz, revoked_at timestamptz);
-- statement
CREATE INDEX sessions_user ON sessions(user_id);
-- statement
CREATE INDEX sessions_expiry ON sessions(expires_at);
-- statement
CREATE TABLE credential_tokens (id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), token_hash text NOT NULL UNIQUE, purpose text NOT NULL CHECK(purpose IN ('setup','reset')), expires_at timestamptz NOT NULL, consumed_at timestamptz, created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now());
-- statement
CREATE TABLE auth_rate_limits (key_hash text PRIMARY KEY, category text NOT NULL, window_start timestamptz NOT NULL DEFAULT now(), count integer NOT NULL DEFAULT 1, expires_at timestamptz NOT NULL);
-- statement
CREATE TABLE audit_events (id uuid PRIMARY KEY, actor_id uuid REFERENCES users(id), target_user_id uuid REFERENCES users(id), event_type text NOT NULL, outcome text NOT NULL, request_id text, metadata jsonb NOT NULL DEFAULT '{}', occurred_at timestamptz NOT NULL DEFAULT now());
-- statement
CREATE INDEX audit_events_time ON audit_events(occurred_at DESC);
-- statement
INSERT INTO roles VALUES ('admin','Admin'),('packing','Packing'),('production','Production'),('rider','Delivery Rider');
-- statement
INSERT INTO permissions VALUES ('access.manage','Manage staff and access'),('workspace.view','Open assigned workspace'),('orders.manage','Book and manage orders'),('production.manage','Manage production assignments'),('production.record','Record actual preparation'),('packing.manage','Check and verify packing'),('delivery.manage','Manage dispatch'),('delivery.own','Act on own delivery assignments'),('payments.report','Report eligible receipts'),('payments.verify','Independently verify payments'),('fleet.manage','Manage fleet'),('settings.manage','Manage business settings');
-- statement
INSERT INTO role_permissions SELECT 'admin',code FROM permissions WHERE code NOT IN ('production.record','delivery.own');
-- statement
INSERT INTO role_permissions VALUES ('packing','workspace.view'),('packing','orders.manage'),('packing','packing.manage'),('packing','delivery.manage'),('packing','payments.report'),('packing','payments.verify'),('production','workspace.view'),('production','production.manage'),('production','production.record'),('rider','workspace.view'),('rider','delivery.own'),('rider','payments.report');
