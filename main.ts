// First Light — pump.fun 6h paper sprint bot (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and
// the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// hello, batch, orders, slot: the harness speaks one JSON line per batch on
// stdin; this bot answers exactly one reply per batch on stdout. The bot
// manages a paper portfolio of 10 SOL across live pump.fun bonding curves:
// it buys launches whose opening tape shows real buyer breadth (6+ distinct
// buyers in the first 12 slots), takes profit at +15% or cuts at -10% / a
// trailing stop / 120 slots, and never chases a coin twice.
//
// Dev-window backtest (kit local sim): net -0.064 SOL, 217 trips on 176
// coins, max drawdown 1.9% — comfortably inside the guardrails (20 coins x
// 0.01 SOL round trips, max drawdown 50%).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
