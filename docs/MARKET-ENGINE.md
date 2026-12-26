# Market data adapter and research-candidate engine

## Source and contract basis

The only implemented venue adapter is **KuCoin Classic Futures public REST**. This is based on the visible legacy repository README and is a deliberate starting adapter, not a verified choice for the inaccessible private/production project. No API key is used.

Official references (checked 2026-12-27):

- [Get All Symbols / active contracts](https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-all-symbols) — `GET /api/v1/contracts/active`, public endpoint, documented weight 3.
- [Get Klines](https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-klines) — `GET /api/v1/kline/query`, public endpoint, documented maximum 500 records per query, weight 3; date range must be paginated.
- [Get Symbol](https://www.kucoin.com/docs-new/rest/futures-trading/market-data/get-symbol) — contract metadata, including base/quote/settlement, status, multiplier and tick size.
- [Rate Limit Rule (Classic)](https://www.kucoin.com/docs-new/rate-limit-rule-classic) — public-pool limits are IP-based; the page describes a 2,000/30-second public quota at VIP0, with endpoint weights and 429 backoff behavior.

The adapter requests the active-contract endpoint and filters for `status=Open`, `quoteCurrency=USDT`, `settleCurrency=USDT`, `isInverse=false`, and no expiry. `XBT` is normalized to `BTC` for the user-facing canonical symbol, but the exchange symbol (`XBTUSDTM`) is retained for API requests. Contract multiplier, tick and lot metadata are preserved. Kline REST rows are interpreted as `[timestamp_ms, open, high, low, close, volume, turnover]`; `volume` is exchange contract-volume, not assumed to be base-asset units. The current adapter preserves volume and does not yet calculate notional/contract-adjusted volume metrics.

The adapter rejects unknown intervals, malformed responses, repeated candle timestamps and ranges exceeding 500 bars; it retries transient 429/5xx/network failures with bounded exponential delay. Incomplete current intervals are excluded before normalization. A missing interval may occur in venue history when no trades were recorded; the signal engine fails closed on a gap rather than forward-filling.

## Current deterministic strategy candidate

`src/signal-engine.js` implements the explicitly experimental `mtf-breakout-v0.1.0` rule:

1. Require at least 25 validated, strictly ordered, gap-free, fresh, closed bars in each of 4h, 1h and 15m.
2. Require 4h and 1h EMA20 direction and EMA slope to agree.
3. Require a 15m close beyond the preceding 20-bar high/low in that same direction, with last-bar volume at least the preceding 20-bar average.
4. Require positive 15m ATR14 and reject ATR/close above 8%.
5. Use the closed 15m close as a **reference entry**, set stop distance to 1.5×ATR, round entry/stop/targets to the exchange tick in conservative directions, and define TP1/TP2/TP3 at 1R/2R/3R from the rounded risk.
6. Require an explicit `roundTripCostRate` input; no fee/slippage assumption is silently invented. Candidate gate tests net TP3 reward/risk against `minNetRR` (default 1.5).
7. Emit a `WATCH` research candidate only. Confidence is `NOT_CALIBRATED`; validation is `UNVERIFIED_RESEARCH_CANDIDATE`; execution is always `NO_ORDERS; WATCH_ONLY`.

This rule is not backed by a historical test, walk-forward, out-of-sample result, funding model, venue-wide liquidity model or verified fee schedule. It must not be described as profitable, proven, or live-ready. The adapter and pure strategy currently run as library modules; the Worker, Telegram bot, D1 persistence and Cron scanner have **not** been wired to execute them.

## Next engineering gates

- Obtain access to the actual private project and confirm KuCoin vs. Toobit (or another venue) before adopting this adapter as the canonical production source.
- Run contract and candle smoke tests from a Cloudflare staging Worker; the sandbox Node runtime could not resolve `api-futures.kucoin.com` during direct live testing. The public endpoint itself returned HTTP 200 via the separate web-fetch service for active contracts and a five-row BTC 15m Kline sample; the fifth row was the still-open interval and is filtered by the adapter. This is not an end-to-end execution of the adapter against the live host.
- Add a shared durable rate limiter and bounded scan scheduling before scanning a 60+ symbol universe; do not parallelize every symbol without accounting for IP-based endpoint weights.
- Decide/verify fee and slippage inputs; preserve source timestamps, raw response lineage, missing intervals and data freshness.
- Implement an independent reproducible backtest using the exact same candidate logic, next-bar paper entry convention, costs, ambiguity handling and out-of-sample protocol before any production signal notifications.
