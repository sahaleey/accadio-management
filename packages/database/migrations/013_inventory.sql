CREATE TABLE inventory_items(id uuid PRIMARY KEY,name text NOT NULL, normalized_name text NOT NULL UNIQUE,category text NOT NULL CHECK(category IN ('ingredient','packaging')),unit text NOT NULL CHECK(unit IN ('g','ml','piece')),stock bigint NOT NULL DEFAULT 0 CHECK(stock BETWEEN 0 AND 1000000000000),minimum bigint NOT NULL DEFAULT 0 CHECK(minimum BETWEEN 0 AND 1000000000),active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,created_by uuid NOT NULL REFERENCES users(id));
-- statement
CREATE TABLE inventory_recipes(id uuid PRIMARY KEY,name text NOT NULL,flavour text NOT NULL,yield_grams bigint NOT NULL CHECK(yield_grams BETWEEN 1 AND 1000000),active boolean NOT NULL DEFAULT true,version integer NOT NULL DEFAULT 1,updated_by uuid NOT NULL REFERENCES users(id));
-- statement
CREATE TABLE inventory_recipe_items(recipe_id uuid NOT NULL REFERENCES inventory_recipes(id),item_id uuid NOT NULL REFERENCES inventory_items(id),quantity bigint NOT NULL CHECK(quantity BETWEEN 1 AND 1000000000),PRIMARY KEY(recipe_id,item_id));
-- statement
CREATE TABLE inventory_usages(id uuid PRIMARY KEY,order_id uuid NOT NULL REFERENCES orders(id),line_id uuid NOT NULL REFERENCES order_lines(id),revision integer NOT NULL,recipe_id uuid NOT NULL REFERENCES inventory_recipes(id),recipe_version integer NOT NULL,maker_id uuid NOT NULL REFERENCES users(id),snapshot jsonb NOT NULL,notes text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(order_id,line_id) REFERENCES order_lines(order_id,id));
-- statement
CREATE TABLE inventory_movements(id uuid PRIMARY KEY,item_id uuid NOT NULL REFERENCES inventory_items(id),kind text NOT NULL CHECK(kind IN ('purchase','count','waste','production')),delta bigint NOT NULL CHECK(delta<>0),balance bigint NOT NULL CHECK(balance>=0),used bigint NOT NULL DEFAULT 0 CHECK(used>=0),wasted bigint NOT NULL DEFAULT 0 CHECK(wasted>=0),supplier text NOT NULL DEFAULT '',reference text NOT NULL DEFAULT '',notes text NOT NULL,usage_id uuid REFERENCES inventory_usages(id),actor_id uuid NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),CHECK((kind='production' AND usage_id IS NOT NULL AND delta=-(used+wasted)) OR (kind<>'production' AND usage_id IS NULL AND used=0)),CHECK(kind<>'purchase' OR delta>0),CHECK(kind<>'waste' OR (delta<0 AND wasted=-delta)));
-- statement
CREATE INDEX inventory_movements_history ON inventory_movements(created_at DESC,id);
-- statement
CREATE INDEX inventory_usages_line ON inventory_usages(order_id,line_id,created_at);
-- statement
CREATE TABLE inventory_commands(actor_id uuid NOT NULL REFERENCES users(id),request_id uuid NOT NULL,payload_hash text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(actor_id,request_id));

-- statement
CREATE UNIQUE INDEX inventory_usage_item ON inventory_movements(usage_id,item_id) WHERE usage_id IS NOT NULL;
