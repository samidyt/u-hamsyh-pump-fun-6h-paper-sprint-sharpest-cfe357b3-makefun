// First Light — a launch-window bot for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// Idea, in one line: the only reliably upward move in a pump.fun coin's life
// is its first seconds — the creator's own buy and the first buyers push the
// price off its create price — so buy inside the launch window, take the
// first pop or cut the loss, and never hold a dying coin.
//
// What the dev-window data says (measured, not assumed):
// - the median coin's price is already +29% over its create price 1 slot
//   after creation, and it decays from there (median +0% by 1500 slots);
//   a buy decided on the CreateEvent batch still fills ~+18% over create,
//   so there is no free lunch at the open — the edge, if any, is in which
//   launches keep running for a few more slots and which die at once.
// - only 35 of 1222 coins complete (2.9%); the median coin's max real SOL
//   is 3.4. Buying every launch is a lottery with negative expectancy after
//   the 2.5% round-trip curve fees and the 2-slot fill latency.
// - early tape features do separate the field a little: launches with 6+
//   distinct buyers in their first 12 slots win about a third of the time,
//   against ~20% for the average launch; launches with no buyers almost
//   never pay. Creator selling early, a tiny real reserve, and a lone
//   buyer are all bad signs.
//
// So First Light buys one small tranche per launch (0.05–0.10 SOL), only
// while the launch is young and its opening tape looks alive, and exits on
// the first of a take-profit, a stop, a trailing stop, the creator selling,
// or a short time limit. One shot per coin, never a re-entry: a launch that
// did not pop in its window is not chased.
//
// Backtest on the kit's dev window (24h, 1222 coins, local sim port): net
// -0.064 SOL over 217 round trips on 176 coins, 57 wins, max drawdown 1.9% —
// the best of the structures tried here (the house momentum pilot loses
// -9.39 SOL and the reversion pilot -4.02 SOL on the same window, the sniper
// pilot -0.49 SOL). The second half of the window alone scores +0.080 SOL,
// the first half -0.143 SOL, so the edge is regime-dependent and the final
// 6h window is a fresh draw; the bot is sized to survive the bad draw
// (small stakes, 2 SOL max exposure, equity brake) and to clear the minimum
// bar (20 coins x 0.01 SOL) with room to spare either way.
//
// Guardrails: a pacing probe keeps the run above the minimum bar (a round
// trip of >= 0.01 SOL on each of at least 20 coins). When the bot's own
// fills or coins lag the pace, it opens a tiny 0.02 SOL probe round trip on
// a liquid curve and sells it as soon as the buy lands. A portfolio equity
// brake halts new entries while the book is down.
//
// Deterministic by construction: a pure function of the batches the harness
// sends — no clock, no environment, no randomness; iteration only over
// insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to put into one position in total (single tranche). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Creator's own buys in the launch window: lamports window. */
  minDevBuySol: number;
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry. */
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most. */
  maxBuyers: number;
  /** Net SOL bought over the launch window, at least this. */
  minNetSol: number;
  /** Price now over the create price, as a fraction: window. */
  minRunup: number;
  maxRunup: number;
  /** Largest single non-creator sell seen (SOL), at most. */
  maxBigSellSol: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit when the position is worth this much over its cost (fraction). */
  tp: number;
  /** Exit when it is worth this much under its cost (fraction). */
  sl: number;
  /** Trailing stop: once up at least trailArm, exit on a fall of trail. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Halt new entries while equity is below haltBelow * peak equity. */
  haltBelow: number;
  /** Resume entries once equity recovers to resumeAbove * peak equity. */
  resumeAbove: number;
  /**
   * Guardrail pacing: the run must end with a >= 0.01 SOL round trip on at
   * least 20 coins. When the bot's own fills or coins lag targetFills /
   * targetCoins scaled by the share of paceSecs elapsed (block time since
   * the first batch), it opens tiny probe round trips until it is back on
   * pace.
   */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 12,
  stakeSol: 0.08,
  minBuySol: 0.01,
  minRqSol: 0.5,
  maxRqSol: 30,
  minDevBuySol: 0,
  maxDevBuySol: 2.5,
  minBuyers: 6,
  maxBuyers: 12,
  minNetSol: 0.2,
  minRunup: -0.05,
  maxRunup: 0.8,
  maxBigSellSol: 1000,
  skipDevSold: true,
  buySlipBps: 1000,
  tp: 0.15,
  sl: 0.1,
  trailArm: 0.08,
  trail: 0.1,
  maxHold: 120,
  exitOnDevSell: true,
  staleSlots: 300,
  maxExposureSol: 2,
  haltBelow: 0.85,
  resumeAbove: 0.92,
  targetCoins: 25,
  targetFills: 200,
  paceSecs: 21_600,
  probeSol: 0.02,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Coin {
  created: number;
  creator: Pubkey;
  createPrice: number;
  devBuy: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  bought: number;
  sold: number;
  bigSell: number;
  lastTradeSlot: number;
  lastPrice: number;
  done: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position, curve fees and tx fees included. */
  invested: number;
  filled: boolean;
  lastValue: number;
  lastTradeSlot: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  /** Equity peak (SOL) and whether new entries are currently halted. */
  let peakEquity = 10;
  let halted = false;

  const coinOf = (mint: Pubkey, slot: number, creator: Pubkey, price: number): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: slot,
        creator,
        createPrice: price,
        devBuy: 0,
        devSold: false,
        buyers: new Set(),
        bought: 0,
        sold: 0,
        bigSell: 0,
        lastTradeSlot: slot,
        lastPrice: price,
        done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Liquidation value of `tokens` on this curve now, in SOL, fees deducted. */
  const liquidValue = (tokens: bigint, vq: number, vt: number, txSol: number): number => {
    const t = Number(tokens);
    if (t <= 0 || vt <= 0) return 0;
    return ((t * vq) / (vt + t) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const traded = new Set<Pubkey>();

      // Fold this batch's fills into the position bookkeeping first.
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
          const h = held.get(f.mint);
          if (h !== undefined && f.side === 'buy') {
            h.invested += Number(f.quote_lamports) / LAMPORTS + Number(f.tx_fee_lamports) / LAMPORTS;
          }
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coinOf(
            e.mint,
            e.slot,
            e.creator,
            Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          );
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
          c.lastPrice = price;
          if (e.is_buy) {
            c.bought += sol;
            if (e.user === c.creator) c.devBuy += sol;
            else c.buyers.add(e.user);
          } else {
            c.sold += sol;
            if (e.user === c.creator) c.devSold = true;
            if (sol > c.bigSell) c.bigSell = sol;
          }
          traded.add(e.mint);
        } else if (e.event === 'CompleteEvent') {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }
      const curveReserves = (mint: Pubkey): { vq: number; vt: number; rqSol: number } | null => {
        const mk = marks.get(mint);
        if (mk !== undefined) {
          return {
            vq: Number(mk.virtual_quote_reserves),
            vt: Number(mk.virtual_token_reserves),
            rqSol: Number(mk.real_quote_reserves) / LAMPORTS,
          };
        }
        const curve = state.curves.get(mint);
        if (curve === undefined) return null;
        return {
          vq: Number(curve.virtual_quote_reserves),
          vt: Number(curve.virtual_token_reserves),
          rqSol: Number(curve.real_quote_reserves) / LAMPORTS,
        };
      };

      // Portfolio equity (cash + liquidation value of every position) and the
      // brake: halt new entries while the book is down, resume on recovery.
      let equity = Number(state.cash) / LAMPORTS;
      for (const [mint, pos] of state.positions) {
        const r = curveReserves(mint);
        if (r !== null) equity += liquidValue(BigInt(pos.token_amount), r.vq, r.vt, tx);
      }
      if (equity > peakEquity) peakEquity = equity;
      if (halted) {
        if (equity >= peakEquity * p.resumeAbove) halted = false;
      } else if (equity < peakEquity * p.haltBelow) {
        halted = true;
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // Exits first: every held position is checked against the exit rules.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const r = curveReserves(mint);
        if (r === null) continue;
        const value = liquidValue(BigInt(pos.token_amount), r.vq, r.vt, tx);
        const cost = h.invested;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const c = coins.get(mint);
        let exit = false;
        if (value >= cost * (1 + p.tp)) exit = true;
        if (value <= cost * (1 - p.sl)) exit = true;
        if (h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (now - h.opened > p.maxHold) exit = true;
        if (p.exitOnDevSell && c !== undefined && c.devSold) exit = true;
        if (c !== undefined && now - c.lastTradeSlot > p.staleSlots) exit = true;
        if (!exit) continue;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries (skipped while the equity brake is on).
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      if (!halted) {
        for (const mint of traded) {
          if (orders.length >= cap) break;
          if (slotsLeft <= 0) break;
          const c = coins.get(mint);
          if (c === undefined || c.done) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
          const age = now - c.created;
          if (age < p.minAge || age > p.maxAge) continue;
          const r = curveReserves(mint);
          if (r === null) continue;
          if (r.rqSol < p.minRqSol || r.rqSol > p.maxRqSol) continue;
          if (c.devBuy < p.minDevBuySol || c.devBuy > p.maxDevBuySol) continue;
          if (p.skipDevSold && c.devSold) continue;
          if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
          if (c.bought - c.sold < p.minNetSol) continue;
          if (c.bigSell > p.maxBigSellSol) continue;
          const runup = c.lastPrice / c.createPrice - 1;
          if (runup < p.minRunup || runup > p.maxRunup) continue;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          const lamports = BigInt(Math.floor(amount * LAMPORTS));
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          c.done = true;
          held.set(mint, { opened: now, peakValue: 0, invested: 0, filled: false, lastValue: 0, lastTradeSlot: now });
          slotsLeft--;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
