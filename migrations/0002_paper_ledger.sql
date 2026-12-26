PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS paper_trades (
  trade_id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('LONG', 'SHORT')),
  status TEXT NOT NULL CHECK (status IN (
    'PENDING_ENTRY', 'ACTIVE', 'TP1', 'TP2', 'COMPLETED', 'STOPPED',
    'CANCELLED', 'EXPIRED', 'INVALIDATED', 'AMBIGUOUS'
  )),
  last_processed_close_time INTEGER,
  terminal INTEGER NOT NULL CHECK (terminal IN (0, 1)),
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_trade_events (
  event_id TEXT PRIMARY KEY,
  trade_id TEXT NOT NULL REFERENCES paper_trades(trade_id) ON DELETE RESTRICT,
  event_time INTEGER NOT NULL,
  event_index INTEGER NOT NULL CHECK (event_index >= 0),
  event_type TEXT NOT NULL,
  details_json TEXT NOT NULL,
  UNIQUE (trade_id, event_time, event_index)
);

CREATE INDEX IF NOT EXISTS idx_paper_trades_status_updated
  ON paper_trades(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_paper_trade_events_trade_time
  ON paper_trade_events(trade_id, event_time, event_index);

CREATE TRIGGER IF NOT EXISTS prevent_paper_trade_delete
BEFORE DELETE ON paper_trades
BEGIN
  SELECT RAISE(ABORT, 'paper_trade_delete_forbidden');
END;

CREATE TRIGGER IF NOT EXISTS prevent_paper_trade_event_update
BEFORE UPDATE ON paper_trade_events
BEGIN
  SELECT RAISE(ABORT, 'paper_trade_event_update_forbidden');
END;

CREATE TRIGGER IF NOT EXISTS prevent_paper_trade_event_delete
BEFORE DELETE ON paper_trade_events
BEGIN
  SELECT RAISE(ABORT, 'paper_trade_event_delete_forbidden');
END;
