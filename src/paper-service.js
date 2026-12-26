import { advancePaperTrade, createPaperTradeState } from './lifecycle.js';
import { createPaperTradeRecord, savePaperTradeStep } from './db.js';

export async function createPaperTradeFromCandidate(db, candidate, { roundTripCostRate, createdAt } = {}) {
  if (!candidate || candidate.status !== 'WATCH' || candidate.execution !== 'NO_ORDERS; WATCH_ONLY'
      || candidate.confidence !== 'NOT_CALIBRATED' || typeof candidate.strategyVersion !== 'string'
      || typeof candidate.id !== 'string' || !candidate.id) {
    throw new TypeError('paper_trade_requires_research_watch_candidate');
  }
  if (!Number.isFinite(roundTripCostRate) || roundTripCostRate < 0 || roundTripCostRate >= 0.1) {
    throw new TypeError('explicit_paper_cost_assumption_required');
  }
  const state = createPaperTradeState({
    id: candidate.id,
    symbol: candidate.symbol,
    direction: candidate.direction,
    entry: candidate.entry,
    stopLoss: candidate.stopLoss,
    tp1: candidate.tp1,
    tp2: candidate.tp2,
    tp3: candidate.tp3,
    roundTripCostRate,
  });
  await createPaperTradeRecord(db, state, createdAt);
  return state;
}

/** Advance one closed candle and return newly persisted events; no Telegram delivery is performed here. */
export async function advanceAndPersistPaperTrade(db, state, candle, updatedAt) {
  if (!state || state.terminal) return Object.freeze({ status: 'TERMINAL', state, events: Object.freeze([]), newlyPersistedEvents: Object.freeze([]) });
  const advanced = advancePaperTrade(state, candle);
  const persistence = await savePaperTradeStep(db, state, advanced.state, advanced.events, updatedAt);
  const newlyPersistedEvents = persistence.status === 'UPDATED' ? advanced.events : Object.freeze([]);
  return Object.freeze({
    status: persistence.status,
    state: advanced.state,
    events: advanced.events,
    newlyPersistedEvents,
  });
}
