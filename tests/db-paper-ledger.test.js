import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaperTradeState, advancePaperTrade } from '../src/lifecycle.js';
import { createPaperTradeRecord, savePaperTradeStep } from '../src/db.js';
import { createPaperTradeFromCandidate, advanceAndPersistPaperTrade } from '../src/paper-service.js';

class PaperLedgerDB {
  constructor() { this.trades = new Map(); this.events = new Map(); }

  prepare(sql) {
    const db = this;
    let values = [];
    const query = {
      bind(...args) { values = args; return query; },
      async run() { return db.run(sql, values); },
      async first() {
        if (sql.includes('SELECT state_json FROM paper_trades')) {
          const row = db.trades.get(values[0]);
          return row ? { state_json: row.state_json } : null;
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
    };
    return query;
  }

  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  async run(sql, values) {
    if (sql.includes('INSERT OR IGNORE INTO paper_trades')) {
      const [trade_id, symbol, direction, status, last_processed_close_time, terminal, state_json, created_at, updated_at] = values;
      if (this.trades.has(trade_id)) return { meta: { changes: 0 } };
      this.trades.set(trade_id, { trade_id, symbol, direction, status, last_processed_close_time, terminal, state_json, created_at, updated_at });
      return { meta: { changes: 1 } };
    }
    if (sql.includes('UPDATE paper_trades')) {
      const [status, last_processed_close_time, terminal, state_json, updated_at, trade_id, symbol, direction, expectedClose] = values;
      const row = this.trades.get(trade_id);
      const expectedMatches = row && row.last_processed_close_time === expectedClose;
      if (!row || row.symbol !== symbol || row.direction !== direction || !expectedMatches || row.terminal !== 0) {
        return { meta: { changes: 0 } };
      }
      Object.assign(row, { status, last_processed_close_time, terminal, state_json, updated_at });
      return { meta: { changes: 1 } };
    }
    if (sql.includes('INSERT OR IGNORE INTO paper_trade_events')) {
      const [event_id, trade_id, event_time, event_index, event_type, details_json, guardId, guardTime, guardState] = values;
      const row = this.trades.get(guardId);
      if (!row || row.trade_id !== trade_id || row.last_processed_close_time !== guardTime || row.state_json !== guardState) {
        return { meta: { changes: 0 } };
      }
      const key = `${trade_id}:${event_time}:${event_index}`;
      if (this.events.has(key)) return { meta: { changes: 0 } };
      this.events.set(key, { event_id, trade_id, event_time, event_index, event_type, details_json });
      return { meta: { changes: 1 } };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
}

const initialState = () => createPaperTradeState({
  id: 'paper-db-1', symbol: 'BTC-USDT', direction: 'LONG',
  entry: 100, stopLoss: 95, tp1: 105, tp2: 110, tp3: 115,
});

const timedCandle = (openTime, values) => ({ openTime, closeTime: openTime + 899_999, ...values });

test('paper ledger creates immutable identity and stores monotonic lifecycle snapshots with events', async () => {
  const db = new PaperLedgerDB();
  const initial = initialState();
  await createPaperTradeRecord(db, initial, '2026-12-27T00:00:00.000Z');
  assert.equal(db.trades.size, 1);
  await assert.rejects(createPaperTradeRecord(db, initial), /paper_trade_id_already_exists/);

  const step = advancePaperTrade(initial, timedCandle(0, { open: 100, high: 106, low: 99.5, close: 105 }));
  const saved = await savePaperTradeStep(db, initial, step.state, step.events, '2026-12-27T00:15:00.000Z');
  assert.deepEqual(saved, { status: 'UPDATED', eventsInserted: 2 });
  assert.equal(db.trades.get(initial.id).status, 'TP1');
  assert.equal(db.events.size, 2);
  assert.deepEqual([...db.events.values()].map((event) => event.event_type), ['ENTRY_FILLED', 'TP1']);
});

test('paper ledger step replay is idempotent and stale divergent writers conflict', async () => {
  const db = new PaperLedgerDB();
  const initial = initialState();
  await createPaperTradeRecord(db, initial);

  const candle = timedCandle(0, { open: 100, high: 106, low: 99.5, close: 105 });
  const first = advancePaperTrade(initial, candle);
  await savePaperTradeStep(db, initial, first.state, first.events);
  assert.deepEqual(await savePaperTradeStep(db, initial, first.state, first.events), { status: 'ALREADY_SAVED', eventsInserted: 0 });
  assert.equal(db.events.size, 2);

  const divergent = advancePaperTrade(initial, timedCandle(900_000, { open: 101, high: 102, low: 99, close: 101 }));
  assert.deepEqual(await savePaperTradeStep(db, initial, divergent.state, divergent.events), { status: 'CONFLICT', eventsInserted: 0 });
  assert.equal(db.trades.get(initial.id).state_json, JSON.stringify(first.state));
  assert.equal(db.events.size, 2);
});

test('paper service accepts only explicit WATCH candidates and releases events only after first persistence', async () => {
  const db = new PaperLedgerDB();
  const candidate = {
    id: 'paper-service-1', symbol: 'BTC-USDT', direction: 'LONG', status: 'WATCH',
    execution: 'NO_ORDERS; WATCH_ONLY', confidence: 'NOT_CALIBRATED', strategyVersion: 'test-v1',
    entry: 100, stopLoss: 95, tp1: 105, tp2: 110, tp3: 115,
  };
  await assert.rejects(createPaperTradeFromCandidate(db, { ...candidate, status: 'ACTIVE' }, { roundTripCostRate: 0.001 }), /research_watch_candidate/);
  const state = await createPaperTradeFromCandidate(db, candidate, { roundTripCostRate: 0.001, createdAt: '2026-12-27T00:00:00.000Z' });
  const candle = timedCandle(0, { open: 100, high: 106, low: 99.5, close: 105 });
  const first = await advanceAndPersistPaperTrade(db, state, candle, '2026-12-27T00:15:00.000Z');
  assert.equal(first.status, 'UPDATED');
  assert.equal(first.state.status, 'TP1');
  assert.equal(first.newlyPersistedEvents.length, 2);

  const replay = await advanceAndPersistPaperTrade(db, state, candle);
  assert.equal(replay.status, 'ALREADY_SAVED');
  assert.equal(replay.newlyPersistedEvents.length, 0);
  assert.equal(db.events.size, 2);
});
