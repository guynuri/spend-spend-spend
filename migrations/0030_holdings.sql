-- Investment holdings and goal earmarks (D-R38). A holding is one security in an investment account (a
-- TASE fund such as a Nasdaq tracker or a money-market fund, a stock, …). Its value comes from the
-- broker's holdings file, a hand edit, or a market price; it is kept in shekels (agorot) like every amount.
CREATE TABLE holdings (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- the broker's security number / ticker (normalized), or the name when the file has none
  security_key TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('stock', 'etf', 'fund', 'money_market', 'bond', 'cash', 'other')),
  quantity REAL NOT NULL DEFAULT 0,
  -- price per unit in `currency` as the file or market gave it (display only)
  price REAL,
  currency TEXT NOT NULL DEFAULT 'ILS',
  value_minor INTEGER NOT NULL,
  cost_minor INTEGER,
  as_of TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('file', 'manual', 'market')),
  -- symbol for automatic prices (e.g. QQQ, TEVA.TA); NULL = value changes only by file or by hand
  market_symbol TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (account_id, security_key)
);
CREATE INDEX holdings_h ON holdings(household_id, account_id);

-- One value per holding per day: "since last time" and goal progress at a past date.
CREATE TABLE holding_values (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  holding_id TEXT NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  value_minor INTEGER NOT NULL,
  UNIQUE (holding_id, date)
);
CREATE INDEX holding_values_h ON holding_values(household_id, holding_id, date);

-- Part of a holding set aside for a goal: a share of its value (basis points) or a fixed amount.
CREATE TABLE goal_allocations (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  holding_id TEXT NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  percent_bp INTEGER CHECK (percent_bp IS NULL OR (percent_bp > 0 AND percent_bp <= 10000)),
  amount_minor INTEGER CHECK (amount_minor IS NULL OR amount_minor > 0),
  created_at TEXT NOT NULL,
  CHECK ((percent_bp IS NULL) <> (amount_minor IS NULL)),
  UNIQUE (goal_id, holding_id)
);
CREATE INDEX goal_allocations_h ON goal_allocations(household_id, holding_id);
