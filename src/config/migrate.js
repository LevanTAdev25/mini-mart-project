const pool = require('./db');

const SQL = `
DO $$
BEGIN
  CREATE TYPE user_role AS ENUM ('ADMIN','MANAGER','CASHIER');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE shift_status AS ENUM ('OPEN','CLOSED','PENDING_APPROVAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE movement_type AS ENUM (
    'IMPORT','SALE','RETURN','EXPIRED_WRITEOFF','DAMAGED','STOCKTAKE_ADJUST'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name VARCHAR(100),
  role user_role NOT NULL DEFAULT 'CASHIER',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(50) UNIQUE NOT NULL,
  name VARCHAR(200) NOT NULL,
  base_unit VARCHAR(20) NOT NULL,
  min_stock_threshold INT DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS product_units (
  id SERIAL PRIMARY KEY,
  product_id INT REFERENCES products(id) ON DELETE CASCADE,
  unit_name VARCHAR(30) NOT NULL,
  conversion_rate INT NOT NULL DEFAULT 1,
  barcode VARCHAR(50) UNIQUE,
  price NUMERIC(15,2) NOT NULL CHECK (price >= 0)
);

CREATE TABLE IF NOT EXISTS inventory_batches (
  id SERIAL PRIMARY KEY,
  batch_code VARCHAR(50) NOT NULL,
  product_id INT REFERENCES products(id),
  import_price NUMERIC(15,2) NOT NULL,
  manufacturing_date DATE,
  expiry_date DATE,
  initial_qty INT NOT NULL CHECK (initial_qty > 0),
  remaining_qty INT NOT NULL CHECK (remaining_qty >= 0),
  status VARCHAR(20) DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_batches_fefo ON inventory_batches (product_id, expiry_date ASC)
  WHERE remaining_qty > 0;

CREATE TABLE IF NOT EXISTS stock_movements (
  id BIGSERIAL PRIMARY KEY,
  product_id INT REFERENCES products(id),
  batch_id INT REFERENCES inventory_batches(id),
  type movement_type NOT NULL,
  qty_change INT NOT NULL,
  before_qty INT NOT NULL,
  after_qty INT NOT NULL,
  reference_type VARCHAR(30),
  reference_id BIGINT,
  note TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(15,2);

-- Backfill sales recorded before the cost snapshot was introduced.
UPDATE stock_movements AS movement
SET unit_cost = batch.import_price
FROM inventory_batches AS batch
WHERE movement.type = 'SALE' AND movement.unit_cost IS NULL AND movement.batch_id = batch.id;

CREATE INDEX IF NOT EXISTS stock_movements_sale_order_idx ON stock_movements(reference_id)
  WHERE type = 'SALE' AND reference_type = 'ORDER';

CREATE TABLE IF NOT EXISTS shifts (
  id SERIAL PRIMARY KEY,
  cashier_id INT REFERENCES users(id),
  opening_cash NUMERIC(15,2) NOT NULL,
  actual_cash NUMERIC(15,2),
  expected_cash NUMERIC(15,2),
  variance NUMERIC(15,2),
  note TEXT,
  status shift_status DEFAULT 'OPEN',
  opened_at TIMESTAMPTZ DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);
-- Ràng buộc: 1 user không mở 2 ca song song
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift_per_user
  ON shifts(cashier_id) WHERE status = 'OPEN';

CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY,
  order_code VARCHAR(30) UNIQUE NOT NULL,
  cashier_id INT REFERENCES users(id),
  shift_id INT REFERENCES shifts(id),
  subtotal NUMERIC(15,2) NOT NULL,
  discount_total NUMERIC(15,2) NOT NULL DEFAULT 0,
  total NUMERIC(15,2) NOT NULL,
  status VARCHAR(20) DEFAULT 'COMPLETED',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128),
  ADD COLUMN IF NOT EXISTS checkout_fingerprint TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS orders_cashier_idempotency_key
  ON orders(cashier_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT REFERENCES orders(id) ON DELETE CASCADE,
  product_id INT REFERENCES products(id),
  unit_id INT REFERENCES product_units(id),
  qty INT NOT NULL,
  unit_price NUMERIC(15,2) NOT NULL,       -- snapshot giá
  base_qty INT NOT NULL,                   -- số lượng quy về base unit
  line_total NUMERIC(15,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT REFERENCES orders(id),
  method VARCHAR(20) NOT NULL, -- CASH / BANK / MIXED
  amount NUMERIC(15,2) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS orders_shift_id ON orders(shift_id);
CREATE INDEX IF NOT EXISTS orders_history_idx ON orders(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS orders_cashier_history_idx ON orders(cashier_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS orders_completed_created_idx ON orders(created_at) WHERE status = 'COMPLETED';
CREATE INDEX IF NOT EXISTS payments_order_id ON payments(order_id);
`;

(async () => {
  try {
    await pool.query(SQL);
    console.log('Migration done');
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
