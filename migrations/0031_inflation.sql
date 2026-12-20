-- Inflation for the tax on investment gains (D-R40).

-- The consumer price index (Central Bureau of Statistics, series 120010), one continuous series across
-- base changes; only ratios mean anything. Public data, shared by every household.
CREATE TABLE cpi_months (
  month TEXT PRIMARY KEY,
  idx REAL NOT NULL,
  fetched_at TEXT NOT NULL
);

-- The purchases of a holding; their costs add up to holdings.cost_minor. A purchase without a date is
-- taxed on its whole gain until the date is set.
CREATE TABLE holding_lots (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  holding_id TEXT NOT NULL REFERENCES holdings(id) ON DELETE CASCADE,
  date TEXT,
  quantity REAL,
  cost_minor INTEGER NOT NULL CHECK (cost_minor > 0),
  created_at TEXT NOT NULL
);
CREATE INDEX holding_lots_h ON holding_lots(household_id, holding_id);

-- what is held today: one purchase each, date not known
INSERT INTO holding_lots (id, household_id, holding_id, date, quantity, cost_minor, created_at)
  SELECT lower(hex(randomblob(12))), household_id, id, NULL, quantity, cost_minor, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM holdings WHERE archived = 0 AND cost_minor > 0;
