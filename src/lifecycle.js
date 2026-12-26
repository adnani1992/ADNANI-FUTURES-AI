export function resolveCandleOutcome({ direction, candle, entry, stopLoss, takeProfit, entryTriggered = true }) {
  if (!['LONG', 'SHORT'].includes(direction)) throw new TypeError('invalid_direction');
  const values = [candle?.open, candle?.high, candle?.low, entry, stopLoss, takeProfit].map(Number);
  if (!values.every(Number.isFinite) || values.some((v) => v <= 0)) throw new TypeError('invalid_price_data');
  const [open, high, low] = values;
  if (high < Math.max(open, low) || low > Math.min(open, high)) throw new TypeError('invalid_candle_ohlc');
  if (direction === 'LONG' ? !(stopLoss < entry && takeProfit > entry) : !(stopLoss > entry && takeProfit < entry)) {
    throw new TypeError('invalid_trade_levels');
  }

  if (!entryTriggered) {
    const filledAtOpen = direction === 'LONG' ? open >= entry : open <= entry;
    const touchedEntry = direction === 'LONG' ? high >= entry : low <= entry;
    if (!filledAtOpen && !touchedEntry) return Object.freeze({ status: 'PENDING_ENTRY' });

    // If an entry is first crossed intrabar, OHLC alone cannot establish whether a stop
    // below/above that entry was touched before or after the position became active.
    if (!filledAtOpen) {
      const stopAlsoTouched = direction === 'LONG' ? low <= stopLoss : high >= stopLoss;
      if (stopAlsoTouched) {
        return Object.freeze({ status: 'AMBIGUOUS', resolution: 'ENTRY_STOP_ORDER_REQUIRES_LOWER_TIMEFRAME' });
      }
    }
  }

  if (direction === 'LONG' && open <= stopLoss) return Object.freeze({ status: 'STOPPED', price: open, reason: 'GAP' });
  if (direction === 'SHORT' && open >= stopLoss) return Object.freeze({ status: 'STOPPED', price: open, reason: 'GAP' });
  if (direction === 'LONG' && open >= takeProfit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit, reason: 'GAP' });
  if (direction === 'SHORT' && open <= takeProfit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit, reason: 'GAP' });

  const stopHit = direction === 'LONG' ? low <= stopLoss : high >= stopLoss;
  const targetHit = direction === 'LONG' ? high >= takeProfit : low <= takeProfit;
  if (stopHit && targetHit) return Object.freeze({ status: 'AMBIGUOUS', resolution: 'LOWER_TIMEFRAME_REQUIRED' });
  if (stopHit) return Object.freeze({ status: 'STOPPED', price: stopLoss });
  if (targetHit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit });
  return Object.freeze({ status: 'OPEN' });
}

const TERMINAL_PAPER_STATES = new Set(['COMPLETED', 'STOPPED', 'CANCELLED', 'EXPIRED', 'INVALIDATED', 'AMBIGUOUS']);
const TARGET_FRACTION = 1 / 3;

function assertPaperLevels({ direction, entry, stopLoss, tp1, tp2, tp3 }) {
  const levels = [entry, stopLoss, tp1, tp2, tp3].map(Number);
  if (!levels.every(Number.isFinite) || levels.some((price) => price <= 0)) throw new TypeError('invalid_paper_trade_prices');
  [entry, stopLoss, tp1, tp2, tp3] = levels;
  if (direction === 'LONG' ? !(stopLoss < entry && entry < tp1 && tp1 < tp2 && tp2 < tp3)
    : !(stopLoss > entry && entry > tp1 && tp1 > tp2 && tp2 > tp3)) throw new TypeError('invalid_paper_trade_levels');
}

function immutablePaperState(state) {
  return Object.freeze({
    ...state,
    filledTargets: Object.freeze([...state.filledTargets]),
    events: Object.freeze([...state.events]),
  });
}

export function createPaperTradeState({ id, symbol, direction, entry, stopLoss, tp1, tp2, tp3, roundTripCostRate = 0 }) {
  if (typeof id !== 'string' || !id || typeof symbol !== 'string' || !symbol || !['LONG', 'SHORT'].includes(direction)) {
    throw new TypeError('invalid_paper_trade_identity');
  }
  if (!Number.isFinite(roundTripCostRate) || roundTripCostRate < 0 || roundTripCostRate >= 0.1) {
    throw new TypeError('invalid_paper_trade_cost');
  }
  assertPaperLevels({ direction, entry, stopLoss, tp1, tp2, tp3 });
  return immutablePaperState({
    id, symbol, direction, referenceEntry: entry, entryPrice: null, stopLoss, tp1, tp2, tp3,
    status: 'PENDING_ENTRY', entryTime: null, lastProcessedCloseTime: null, remainingFraction: 1,
    filledTargets: [], grossR: 0, estimatedCostR: 0, netR: 0,
    roundTripCostRate, events: [], terminal: false,
  });
}

function paperEvent(state, type, candle, details = {}) {
  return Object.freeze({ tradeId: state.id, type, time: candle.closeTime, ...details });
}

function closeRemaining(state, candle, price, reason) {
  const risk = Math.abs(state.entryPrice - state.stopLoss);
  const directionSign = state.direction === 'LONG' ? 1 : -1;
  const grossRPerUnit = ((price - state.entryPrice) * directionSign) / risk;
  const costRPerUnit = (state.entryPrice * state.roundTripCostRate) / risk;
  const fraction = state.remainingFraction;
  const grossR = state.grossR + fraction * grossRPerUnit;
  const estimatedCostR = state.estimatedCostR + fraction * costRPerUnit;
  const netR = grossR - estimatedCostR;
  const event = paperEvent(state, 'STOPPED', candle, { price, reason, fraction, netRContribution: fraction * (grossRPerUnit - costRPerUnit) });
  return immutablePaperState({
    ...state, status: 'STOPPED', remainingFraction: 0, grossR, estimatedCostR, netR,
    terminal: true, lastProcessedCloseTime: candle.closeTime, events: [...state.events, event],
  });
}

function applyReachedTargets(state, candle, reached) {
  let next = state;
  const events = [];
  const directionSign = state.direction === 'LONG' ? 1 : -1;
  const risk = Math.abs(state.entryPrice - state.stopLoss);
  const costRPerUnit = (state.entryPrice * state.roundTripCostRate) / risk;
  for (const [number, price] of reached) {
    if (next.filledTargets.includes(number) || next.remainingFraction <= 0) continue;
    const fraction = Math.min(TARGET_FRACTION, next.remainingFraction);
    const grossRPerUnit = ((price - next.entryPrice) * directionSign) / risk;
    const grossR = next.grossR + fraction * grossRPerUnit;
    const estimatedCostR = next.estimatedCostR + fraction * costRPerUnit;
    const targetEvent = paperEvent(next, `TP${number}`, candle, {
      price, fraction, netRContribution: fraction * (grossRPerUnit - costRPerUnit),
    });
    events.push(targetEvent);
    next = {
      ...next,
      status: `TP${number}`,
      filledTargets: [...next.filledTargets, number],
      remainingFraction: Math.max(0, next.remainingFraction - fraction),
      grossR,
      estimatedCostR,
      netR: grossR - estimatedCostR,
    };
  }
  if (next.remainingFraction <= 1e-12) {
    events.push(paperEvent(next, 'COMPLETED', candle, { netR: next.netR }));
    next = { ...next, status: 'COMPLETED', remainingFraction: 0, terminal: true };
  }
  return {
    state: immutablePaperState({ ...next, lastProcessedCloseTime: candle.closeTime, events: [...state.events, ...events] }),
    events: Object.freeze(events),
  };
}

function advanceActivePaperTrade(state, candle) {
  const open = Number(candle.open);
  const high = Number(candle.high);
  const low = Number(candle.low);
  const long = state.direction === 'LONG';
  const stopGap = long ? open <= state.stopLoss : open >= state.stopLoss;
  if (stopGap) {
    const next = closeRemaining(state, candle, open, 'GAP');
    return { state: next, events: Object.freeze(next.events.slice(state.events.length)) };
  }

  const stopHit = long ? low <= state.stopLoss : high >= state.stopLoss;
  const targets = [[1, state.tp1], [2, state.tp2], [3, state.tp3]];
  const reached = targets.filter(([number, price]) => !state.filledTargets.includes(number)
    && (long ? (open >= price || high >= price) : (open <= price || low <= price)));
  if (stopHit && reached.length > 0) {
    const event = paperEvent(state, 'AMBIGUOUS', candle, { reason: 'STOP_AND_TARGET_TOUCHED_WITH_UNKNOWN_ORDER' });
    const next = immutablePaperState({
      ...state, status: 'AMBIGUOUS', terminal: true, lastProcessedCloseTime: candle.closeTime,
      events: [...state.events, event],
    });
    return { state: next, events: Object.freeze([event]) };
  }
  if (stopHit) {
    const next = closeRemaining(state, candle, state.stopLoss, 'LEVEL_TOUCHED');
    return { state: next, events: Object.freeze(next.events.slice(state.events.length)) };
  }
  if (reached.length > 0) return applyReachedTargets(state, candle, reached);
  return {
    state: immutablePaperState({ ...state, lastProcessedCloseTime: candle.closeTime }),
    events: Object.freeze([]),
  };
}

export function advancePaperTrade(state, candle) {
  if (!state || !candle || !['LONG', 'SHORT'].includes(state.direction)
      || !Array.isArray(state.events) || !Array.isArray(state.filledTargets)) throw new TypeError('invalid_paper_trade_step');
  if (TERMINAL_PAPER_STATES.has(state.status)) return Object.freeze({ state, events: Object.freeze([]) });
  const ohlc = [candle.open, candle.high, candle.low, candle.close].map(Number);
  if (!ohlc.every(Number.isFinite) || ohlc.some((price) => price <= 0)) throw new TypeError('invalid_paper_candle');
  const [open, high, low, close] = ohlc;
  if (high < Math.max(open, low, close) || low > Math.min(open, high, close)) throw new TypeError('invalid_paper_candle_ohlc');
  if (!Number.isFinite(candle.openTime) || !Number.isFinite(candle.closeTime) || candle.closeTime <= candle.openTime) {
    throw new TypeError('invalid_paper_candle_time');
  }
  if (state.lastProcessedCloseTime !== null && candle.closeTime <= state.lastProcessedCloseTime) {
    throw new Error('paper_candles_not_strictly_ordered');
  }
  const timedCandle = { ...candle, open, high, low, close };

  if (state.status === 'PENDING_ENTRY') {
    const entryResult = resolveCandleOutcome({
      direction: state.direction,
      candle: timedCandle,
      entry: state.referenceEntry,
      stopLoss: state.stopLoss,
      takeProfit: state.tp3,
      entryTriggered: false,
    });
    if (entryResult.status === 'PENDING_ENTRY') {
      return Object.freeze({ state: immutablePaperState({ ...state, lastProcessedCloseTime: candle.closeTime }), events: Object.freeze([]) });
    }
    if (entryResult.status === 'AMBIGUOUS') {
      const event = paperEvent(state, 'AMBIGUOUS', candle, { reason: entryResult.resolution });
      const next = immutablePaperState({ ...state, status: 'AMBIGUOUS', terminal: true, lastProcessedCloseTime: candle.closeTime, events: [...state.events, event] });
      return Object.freeze({ state: next, events: Object.freeze([event]) });
    }
    if ((entryResult.status === 'STOPPED' || entryResult.status === 'TARGET_HIT') && entryResult.reason === 'GAP') {
      const reason = entryResult.status === 'STOPPED' ? 'OPEN_GAPPED_THROUGH_STOP' : 'OPEN_GAPPED_BEYOND_TP3';
      const event = paperEvent(state, 'CANCELLED', candle, { reason });
      const next = immutablePaperState({ ...state, status: 'CANCELLED', terminal: true, lastProcessedCloseTime: candle.closeTime, events: [...state.events, event] });
      return Object.freeze({ state: next, events: Object.freeze([event]) });
    }

    const filledAtOpen = state.direction === 'LONG' ? open >= state.referenceEntry : open <= state.referenceEntry;
    const entryPrice = filledAtOpen ? open : state.referenceEntry;
    const invalidFill = state.direction === 'LONG'
      ? entryPrice <= state.stopLoss || entryPrice >= state.tp1
      : entryPrice >= state.stopLoss || entryPrice <= state.tp1;
    if (invalidFill) {
      const event = paperEvent(state, 'CANCELLED', candle, { reason: 'ENTRY_GAP_PAST_VALID_FILL_ZONE' });
      const next = immutablePaperState({ ...state, status: 'CANCELLED', terminal: true, lastProcessedCloseTime: candle.closeTime, events: [...state.events, event] });
      return Object.freeze({ state: next, events: Object.freeze([event]) });
    }
    const filled = immutablePaperState({
      ...state, status: 'ACTIVE', entryPrice, entryTime: candle.openTime, lastProcessedCloseTime: candle.closeTime,
      events: [...state.events, paperEvent(state, 'ENTRY_FILLED', candle, { price: entryPrice, fillMode: filledAtOpen ? 'OPEN' : 'LEVEL' })],
    });
    const advanced = advanceActivePaperTrade(filled, timedCandle);
    return Object.freeze({ state: advanced.state, events: Object.freeze([filled.events.at(-1), ...advanced.events]) });
  }

  if (!['ACTIVE', 'TP1', 'TP2'].includes(state.status)) throw new TypeError('invalid_paper_trade_status');
  return Object.freeze(advanceActivePaperTrade(state, timedCandle));
}
