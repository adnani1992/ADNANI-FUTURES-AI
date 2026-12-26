export function calculateRiskReward({ direction, entry, stopLoss, takeProfit, fees = 0, slippage = 0 }) {
  const values = [entry, stopLoss, takeProfit, fees, slippage].map(Number);
  if (!values.every(Number.isFinite)) throw new TypeError('risk_values_must_be_finite');
  [entry, stopLoss, takeProfit, fees, slippage] = values;
  if (entry <= 0 || stopLoss <= 0 || takeProfit <= 0 || fees < 0 || slippage < 0) throw new RangeError('invalid_risk_values');
  const risk = direction === 'LONG' ? entry - stopLoss : direction === 'SHORT' ? stopLoss - entry : NaN;
  const reward = direction === 'LONG' ? takeProfit - entry : direction === 'SHORT' ? entry - takeProfit : NaN;
  if (!Number.isFinite(risk) || risk <= 0 || reward <= 0) throw new RangeError('invalid_signal_geometry');
  const cost = entry * (fees + slippage);
  const netReward = reward - cost;
  if (netReward <= 0) throw new RangeError('non_positive_net_reward');
  return Object.freeze({ risk, grossReward: reward, estimatedRoundTripCost: cost, netReward, riskReward: netReward / (risk + cost) });
}

export function estimatePositionSize({ equity, riskFraction, entry, stopLoss }) {
  const values = [equity, riskFraction, entry, stopLoss].map(Number);
  if (!values.every(Number.isFinite)) throw new TypeError('position_values_must_be_finite');
  [equity, riskFraction, entry, stopLoss] = values;
  if (equity <= 0 || riskFraction <= 0 || riskFraction > 0.01 || entry <= 0 || stopLoss <= 0 || entry === stopLoss) {
    throw new RangeError('position_risk_limit_or_values_invalid');
  }
  const riskBudget = equity * riskFraction;
  return Object.freeze({ riskBudget, quantity: riskBudget / Math.abs(entry - stopLoss), notional: (riskBudget / Math.abs(entry - stopLoss)) * entry });
}
