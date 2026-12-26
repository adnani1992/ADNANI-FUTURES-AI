# Target architecture and current boundary

## Request/data flow

`Telegram webhook → authentication and input validation → idempotency guard → Telegram command router → D1 persistence → Telegram Bot API response`.

The Worker is currently the only wired runtime. The standalone library now includes a read-only KuCoin Futures adapter, per-contract 4h/1h/15m scanner, and experimental candidate engine, but those modules are not connected to the Worker, D1, Telegram, or Cron. `/health` correctly reports `signals: not_configured` for the Worker runtime.

## Logical modules for staged development

1. **Market data adapters** — a read-only KuCoin Futures REST adapter is implemented locally; canonical symbol and candle validation are present. KuCoin is not yet verified as the active project's production source.
2. **Universe and scan orchestration** — active USDT-settled contract discovery and a single-contract 4h/1h/15m scanner are implemented locally; shared rate limiting, bounded universe scans, scheduling and scan-run persistence remain outstanding.
3. **Deterministic analysis** — versioned `mtf-breakout-v0.1.0` candidate logic runs only on closed candles; it emits `WATCH` with uncalibrated/unverified labels and does not execute orders.
4. **Risk gate and signal lifecycle** — validate direction/entry/stop/targets, costs, exposure and expiry; persist lifecycle events and use conservative resolution when OHLC cannot establish event ordering.
5. **Research validation** — reproducible historical data snapshots, fees/slippage/funding, no-lookahead tests, walk-forward and out-of-sample evaluation; paper simulation only.
6. **Telegram interface** — public commands, localized keyboard, and later admin tools only after server-side roles/allowlists, audit events, rate limits and authorization tests exist.
7. **Dashboard and observability** — authenticated read/control API, truthful health and scan status, audit and error views; no secrets or private operational data in public endpoints.

## Persistence

The initial D1 migration is additive and names its tables without assuming compatibility with any existing database. It creates users, webhook update deduplication, a constrained signal record, lifecycle events and audit events. Do not apply it to an existing production database before schema comparison, backup, restore validation and a migration/rollback review.

## Delivery phases

- **A — Access and baseline audit (blocked):** inspect both GitHub repositories, branches, workflows, current Worker configuration and D1 schema; verify what is actually deployed. Requires GitHub and Cloudflare connectors.
- **B — Isolated foundation (implemented locally):** Worker routes, Telegram secret validation, basic commands, D1 schema, tests and non-deploying CI.
- **C — Staging integration (not started):** create isolated D1/Worker, configure secrets outside Git, register a staging bot webhook, exercise retries and inspect logs.
- **D — Market data and quant engine (partial locally):** KuCoin adapter and candidate logic are implemented as isolated modules. Production source confirmation, Cloudflare runtime integration, cost provenance, data lineage, backtest and out-of-sample validation remain outstanding.
- **E — Validation and user experience (not started):** backtest, paper trading, dashboard and admin capabilities with evidence and security tests.
- **F — Controlled production migration (blocked):** backup/restore evidence, release review, explicit operational authorization, rollback plan, post-deploy verification.
