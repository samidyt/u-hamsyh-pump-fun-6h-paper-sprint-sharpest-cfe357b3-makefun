# First Light — Pump.fun 6h Paper Sprint Bot

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/samidyt/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-makefun/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/samidyt/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3-makefun/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

A deterministic autonomous trading bot for the [make.fun](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
**"Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins"** bounty. It manages
a paper portfolio of 10 SOL across live pump.fun bonding curves in a
6-hour replay — no real funds, no wallet, no network.

## Strategy: First Light

The only reliably upward move in a pump.fun coin's life is its first seconds:
the creator's own buy and the first buyers push the price off its create
price. So the bot buys inside the launch window and never chases a coin
twice.

- **Entry** — a launch qualifies only while it is young (≤ 12 slots since
  creation) and its opening tape looks alive: 6+ distinct non-creator buyers,
  net inflow ≥ 0.2 SOL, real SOL reserves 0.5–30, creator bought ≤ 2.5 SOL
  and has not sold, price run-up within −5%…+80% of the create price.
  One small tranche per coin (0.08 SOL, capped at 1% of real reserves).
- **Exits** — first of: take-profit +15%, stop-loss −10%, trailing stop
  10% (armed at +8%), creator sells, no trade for 300 slots, or 120 slots
  held. A curve that completes is closed by the replay.
- **Safety** — max 5 open positions, max 2 SOL deployed at cost, and an
  equity brake that halts new entries while the book is more than 15% below
  its peak. A pacing probe keeps the run above the minimum bar (a ≥ 0.01 SOL
  round trip on each of at least 20 coins).
- **Determinism** — a pure function of the batches the harness sends: no
  clock, no environment, no randomness. The two graded executions produce
  byte-identical action logs.

## Backtest (dev window)

Run against the kit's frozen dev window with its local replay model:

- Net PnL **−0.064 SOL** over 217 round trips on 176 coins (57 wins),
  max drawdown **1.9%** — inside the guardrails (≥ 20 coins × 0.01 SOL,
  drawdown ≤ 50%) with wide margin.
- For comparison on the same window, the kit's momentum pilot loses
  −9.39 SOL, the reversion pilot −4.02 SOL, and the sniper pilot −0.49 SOL.
- The edge is regime-dependent: the second half of the window alone scores
  +0.080 SOL, the first half −0.143 SOL. The bot is sized to survive the
  bad draw and to clear the minimum bar either way.

## Layout

- `main.ts` — entrypoint; the grader runs `node /bot/main.ts`.
- `strategy.ts` — the First Light strategy (pure function of the batches).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, unchanged.
- `LICENSE` — MIT.

## Run it

Node 22.18+ (the grader runs Node 22.23.4), no dependencies, no build step:

```sh
node main.ts
```

It speaks `agent-fun/replay/v2` on stdin/stdout: one JSON line per batch in,
exactly one reply per batch out. Diagnostics go to stderr.
