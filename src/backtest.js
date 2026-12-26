import { generateCandidate, STRATEGY_VERSION } from './signal-engine.js';
import { advancePaperTrade, createPaperTradeState } from './lifecycle.js';
import { assertOrderedCandles } from './market-data.js';

const DECISION_TIMEFRAME_MS = 15 * 60_000;
const TIMEFRAME_MS = Object.freeze({ '4h': 14_400_000, '1h': 3_600_000, '15m': DECISION_TIMEFRAME_MS });
const DATA_ERROR_PREFIXES = ['insufficient_', 'invalid_', 'mixed_', 'gapped_', 'stale_or_open_', 'candles_'];

function assertSeries(candles, timeframe, symbol) {
  assertOrderedCandles(candles);
  const duration = TIMEFRAME_MS[timeframe];
  if (candles.some((c) => c.timeframe !== timeframe || c.quality !== 'valid' || c.symbol !== symbol
      || c.closeTime !== c.openTime + duration - 1)) {
    throw new TypeError(`invalid_${timeframe}_series`);
  }
  if (candles.some((c, i) => i > 0 && c.openTime - candles[i - 1].openTime !== duration)) {
    throw new Error(`gapped_${timeframe}_series`);
  }
}

function makeTradeRecord(state, exitStatus, mark = null) {
  const terminal = ['COMPLETED', 'STOPPED'].includes(exitStatus);
  const exitEvent = [...state.events].reverse().find((event) => ['TP3', 'STOPPED'].includes(event.type));
  const exitTime = terminal ? exitEvent?.time ?? null : mark?.time ?? null;
  return Object.freeze({
    signalId: state.id,
    symbol: state.symbol,
    direction: state.direction,
    entryTime: state.entryTime,
    entryPrice: state.entryPrice,
    stopLoss: state.stopLoss,
    takeProfits: Object.freeze([state.tp1, state.tp2, state.tp3]),
    exitTime,
    exitPrice: terminal ? exitEvent?.price ?? null : null,
    exitStatus,
    filledTargets: state.filledTargets,
    remainingFraction: state.remainingFraction,
    grossRToDate: state.grossR,
    estimatedCostRToDate: state.estimatedCostR,
    netR: terminal ? state.netR : null,
    partialNetRToDate: terminal ? null : state.netR,
    holdingMs: terminal && exitTime !== null && state.entryTime !== null ? Math.max(0, exitTime - state.entryTime) : null,
    markPrice: mark?.price ?? null,
    markTime: mark?.time ?? null,
    events: state.events,
  });
}

function descriptiveMetrics(trades) {
  if (trades.length === 0) return null;
  const net = trades.map((trade) => trade.netR);
  const wins = net.filter((value) => value > 0);
  const losses = net.filter((value) => value < 0);
  const grossWins = wins.reduce((sum, value) => sum + value, 0);
  const grossLosses = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  let cumulative = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  let currentWins = 0;
  let currentLosses = 0;
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  for (const value of net) {
    cumulative += value;
    peak = Math.max(peak, cumulative);
    maxDrawdownR = Math.max(maxDrawdownR, peak - cumulative);
    if (value > 0) {
      currentWins += 1;
      currentLosses = 0;
    } else if (value < 0) {
      currentLosses += 1;
      currentWins = 0;
    } else {
      currentWins = 0;
      currentLosses = 0;
    }
    maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWins);
    maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLosses);
  }
  return Object.freeze({
    resolvedTrades: trades.length,
    wins: wins.length,
    losses: losses.length,
    breakevenOrNegativeAfterCosts: net.filter((value) => value <= 0).length,
    winRate: wins.length / trades.length,
    profitFactor: grossLosses > 0 ? grossWins / grossLosses : null,
    profitFactorUnavailableReason: grossLosses > 0 ? null : 'NO_NET_LOSSES_IN_SAMPLE',
    expectancyR: net.reduce((sum, value) => sum + value, 0) / trades.length,
    averageWinR: wins.length ? grossWins / wins.length : null,
    averageLossR: losses.length ? losses.reduce((sum, value) => sum + value, 0) / losses.length : null,
    maxDrawdownR,
    averageGrossR: trades.reduce((sum, trade) => sum + trade.grossRToDate, 0) / trades.length,
    averageEstimatedCostR: trades.reduce((sum, trade) => sum + trade.estimatedCostRToDate, 0) / trades.length,
    averageHoldingMs: trades.reduce((sum, trade) => sum + trade.holdingMs, 0) / trades.length,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    sharpeRatio: null,
    sortinoRatio: null,
    fundingImpactR: null,
    uncomputedMetrics: ['sharpeRatio', 'sortinoRatio', 'fundingImpactR'],
  });
}

/**
 * Replays the exact signal engine over ordered, closed candles. Every decision sees
 * only candles whose closeTime is at or before the 15m decision close. WATCH signals
 * fill at the next 15m open and share the paper lifecycle's one-third TP1/TP2/TP3
 * transitions. Ambiguous OHLC order halts the replay and withholds performance metrics.
 */
export function runBacktest({
  candles4h,
  candles1h,
  candles15m,
  tickSize,
  roundTripCostRate,
  minNetRR = 1.5,
  minimumTradeSample = 30,
} = {}) {
  if (!Array.isArray(candles15m) || candles15m.length === 0) throw new TypeError('candles_required');
  const symbol = candles15m[0]?.symbol;
  assertSeries(candles4h, '4h', symbol);
  assertSeries(candles1h, '1h', symbol);
  assertSeries(candles15m, '15m', symbol);
  if (candles15m.some((c, i) => i > 0 && c.openTime - candles15m[i - 1].openTime !== DECISION_TIMEFRAME_MS)) {
    throw new Error('gapped_15m_series');
  }
  if (!Number.isFinite(tickSize) || tickSize <= 0 || !Number.isFinite(roundTripCostRate)
      || roundTripCostRate < 0 || roundTripCostRate >= 0.1) throw new TypeError('explicit_valid_cost_and_tick_assumptions_required');
  if (!Number.isInteger(minimumTradeSample) || minimumTradeSample < 1) throw new TypeError('invalid_minimum_trade_sample');

  const decisions = [];
  const signals = [];
  const trades = [];
  const dataRejections = {};
  let candidateCount = 0;
  let noSetupCount = 0;
  let rejectedCount = 0;
  let pending = null;
  let active = null;
  let haltedReason = null;

  for (let i = 24; i < candles15m.length && !haltedReason; i += 1) {
    const candle = candles15m[i];
    let tradeHandledThisBar = false;

    if (pending) {
      const { candidate, signalRecord } = pending;
      pending = null;
      const open = candle.open;
      const crossedStop = candidate.direction === 'LONG' ? open <= candidate.stopLoss : open >= candidate.stopLoss;
      const gappedPastTP1 = candidate.direction === 'LONG' ? open >= candidate.tp1 : open <= candidate.tp1;
      if (crossedStop || gappedPastTP1) {
        signalRecord.outcome = 'NOT_FILLED_GAP';
        signalRecord.fillRejection = crossedStop ? 'OPEN_GAPPED_THROUGH_STOP' : 'OPEN_GAPPED_PAST_TP1';
      } else {
        const initial = createPaperTradeState({
          id: candidate.id,
          symbol: candidate.symbol,
          direction: candidate.direction,
          entry: open,
          stopLoss: candidate.stopLoss,
          tp1: candidate.tp1,
          tp2: candidate.tp2,
          tp3: candidate.tp3,
          roundTripCostRate,
        });
        const step = advancePaperTrade(initial, candle);
        signalRecord.outcome = 'ENTERED_NEXT_15M_OPEN';
        signalRecord.fillPrice = open;
        tradeHandledThisBar = true;
        if (step.state.status === 'AMBIGUOUS') {
          trades.push(makeTradeRecord(step.state, 'AMBIGUOUS'));
          signalRecord.finalStatus = 'AMBIGUOUS';
          haltedReason = 'AMBIGUOUS_INTRABAR_ORDER_REQUIRES_LOWER_TIMEFRAME';
        } else if (['STOPPED', 'COMPLETED'].includes(step.state.status)) {
          trades.push(makeTradeRecord(step.state, step.state.status));
          signalRecord.finalStatus = step.state.status;
        } else if (step.state.status === 'CANCELLED') {
          signalRecord.outcome = 'NOT_FILLED_GAP';
          signalRecord.fillRejection = step.state.events.at(-1)?.reason ?? 'ENTRY_CANCELLED';
          tradeHandledThisBar = false;
        } else {
          active = step.state;
        }
      }
    } else if (active) {
      const step = advancePaperTrade(active, candle);
      active = step.state;
      tradeHandledThisBar = true;
      if (active.status === 'AMBIGUOUS') {
        trades.push(makeTradeRecord(active, 'AMBIGUOUS'));
        const signalRecord = signals.find((item) => item.id === active.id);
        if (signalRecord) signalRecord.finalStatus = 'AMBIGUOUS';
        active = null;
        haltedReason = 'AMBIGUOUS_INTRABAR_ORDER_REQUIRES_LOWER_TIMEFRAME';
      } else if (['STOPPED', 'COMPLETED'].includes(active.status)) {
        trades.push(makeTradeRecord(active, active.status));
        const signalRecord = signals.find((item) => item.id === active.id);
        if (signalRecord) signalRecord.finalStatus = active.status;
        active = null;
      }
    }

    if (haltedReason || active || pending || tradeHandledThisBar) continue;

    const signalCloseTime = candle.closeTime;
    const closed4h = candles4h.filter((higher) => higher.closeTime <= signalCloseTime);
    const closed1h = candles1h.filter((higher) => higher.closeTime <= signalCloseTime);
    let decision;
    try {
      decision = generateCandidate({
        candles4h: closed4h,
        candles1h: closed1h,
        candles15m: candles15m.slice(0, i + 1),
        now: signalCloseTime,
        tickSize,
        roundTripCostRate,
        minNetRR,
      });
    } catch (error) {
      const reason = String(error?.message ?? 'unknown_data_error').slice(0, 100);
      if (!DATA_ERROR_PREFIXES.some((prefix) => reason.startsWith(prefix))) throw error;
      dataRejections[reason] = (dataRejections[reason] ?? 0) + 1;
      rejectedCount += 1;
      decisions.push(Object.freeze({
        signalCloseTime,
        status: 'REJECTED_DATA',
        latest4hCloseTimeUsed: closed4h.at(-1)?.closeTime ?? null,
        latest1hCloseTimeUsed: closed1h.at(-1)?.closeTime ?? null,
        reason,
      }));
      continue;
    }

    if (decision.status === 'WATCH') {
      candidateCount += 1;
      const signalRecord = {
        id: decision.id,
        symbol: decision.symbol,
        direction: decision.direction,
        generatedAt: decision.createdAt,
        status: decision.status,
        entryReference: decision.entry,
        stopLoss: decision.stopLoss,
        tp1: decision.tp1,
        tp2: decision.tp2,
        tp3: decision.tp3,
        outcome: 'PENDING_NEXT_15M_OPEN',
        dataAvailability: Object.freeze({
          signalCloseTime,
          latest4hCloseTimeUsed: closed4h.at(-1).closeTime,
          latest1hCloseTimeUsed: closed1h.at(-1).closeTime,
        }),
      };
      signals.push(signalRecord);
      pending = { candidate: decision, signalRecord };
      decisions.push(Object.freeze({
        signalCloseTime,
        status: 'WATCH',
        signalId: decision.id,
        latest4hCloseTimeUsed: closed4h.at(-1).closeTime,
        latest1hCloseTimeUsed: closed1h.at(-1).closeTime,
      }));
    } else {
      noSetupCount += 1;
      if (decision.status === 'REJECTED') rejectedCount += 1;
      decisions.push(Object.freeze({
        signalCloseTime,
        status: decision.status,
        reason: decision.reason ?? null,
        latest4hCloseTimeUsed: closed4h.at(-1)?.closeTime ?? null,
        latest1hCloseTimeUsed: closed1h.at(-1)?.closeTime ?? null,
      }));
    }
  }

  if (pending) pending.signalRecord.outcome = 'NOT_EXECUTED_NO_FUTURE_BAR';
  if (active) {
    trades.push(makeTradeRecord(active, 'OPEN_AT_DATA_END', {
      price: candles15m.at(-1).close,
      time: candles15m.at(-1).closeTime,
    }));
  }

  const incomplete = trades.some((trade) => ['AMBIGUOUS', 'OPEN_AT_DATA_END'].includes(trade.exitStatus));
  const resolved = trades.filter((trade) => ['STOPPED', 'COMPLETED'].includes(trade.exitStatus));
  const metrics = incomplete ? null : descriptiveMetrics(resolved);
  const evaluationStatus = incomplete
    ? 'INCOMPLETE_UNRESOLVED_OUTCOME'
    : resolved.length < minimumTradeSample ? 'INSUFFICIENT_SAMPLE'
      : 'DESCRIPTIVE_ONLY_NOT_VALIDATED';

  return Object.freeze({
    schemaVersion: 'adnani-backtest-v0.2.0',
    strategyVersion: STRATEGY_VERSION,
    symbol,
    evaluationStatus,
    haltedReason,
    livePromotionAllowed: false,
    methodology: Object.freeze({
      decisionTimeframe: '15m',
      decisionUsesOnlyClosedCandles: true,
      higherTimeframeCloseMustBeAtOrBeforeDecisionClose: true,
      entryFill: 'next_15m_open',
      targetMode: 'ONE_THIRD_EACH_TP1_TP2_TP3',
      ambiguousStopTargetPolicy: 'HALT_AND_REPORT; requires lower-timeframe data',
      roundTripCostRate,
      costModel: 'explicit combined rate applied to each exited tranche; fees and slippage are not separated',
      funding: 'not_modeled',
      walkForward: 'not_implemented',
      outOfSample: 'not_implemented',
    }),
    counts: Object.freeze({
      decisionBars: decisions.length,
      watchCandidates: candidateCount,
      noSetup: noSetupCount,
      rejected: rejectedCount,
      dataRejections: Object.freeze(dataRejections),
      enteredTrades: trades.length,
      resolvedTrades: resolved.length,
      unfilledCandidates: signals.filter((item) => item.outcome === 'NOT_FILLED_GAP').length,
      unexecutedAtDataEnd: signals.filter((item) => item.outcome === 'NOT_EXECUTED_NO_FUTURE_BAR').length,
      ambiguousTrades: trades.filter((trade) => trade.exitStatus === 'AMBIGUOUS').length,
      openAtDataEnd: trades.filter((trade) => trade.exitStatus === 'OPEN_AT_DATA_END').length,
    }),
    metrics,
    signals: Object.freeze(signals.map((item) => Object.freeze(item))),
    trades: Object.freeze(trades),
    decisions: Object.freeze(decisions),
  });
}
