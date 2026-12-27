// Creates the tables and the small data set a developer usually tests with.
import pg from "pg";
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
await c.query(`
CREATE TABLE customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, name text NOT NULL, country text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE products (id serial PRIMARY KEY, name text NOT NULL, category text NOT NULL, description text NOT NULL, price_cents int NOT NULL CHECK (price_cents > 0));
CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id), status text NOT NULL CHECK (status IN ('pending','paid','shipped')), total_cents int NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE order_items (id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id), product_id int NOT NULL REFERENCES products(id), quantity int NOT NULL, unit_price_cents int NOT NULL);
INSERT INTO customers (email, name, country) SELECT 'demo'||g||'@example.test', 'Customer '||g, (ARRAY['ES','MX','US'])[1+g%3] FROM generate_series(1,5) g;
INSERT INTO products (name, category, description, price_cents) SELECT 'Product '||g, (ARRAY['Books','Garden','Tools'])[1+g%3], repeat('A useful description. ', 12), 500+g*100 FROM generate_series(1,10) g;
INSERT INTO orders (customer_id, status, total_cents) SELECT 1+g%5, (ARRAY['pending','paid','shipped'])[1+g%3], 1000+g*50 FROM generate_series(1,20) g;
INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) SELECT 1+g%20, 1+g%10, 1+g%3, 500+g*10 FROM generate_series(1,40) g;
`);
await c.end();
