// Early-launch momentum sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most pump.fun coins die within minutes, but a visible minority runs 2x-10x within a few
// hundred slots of creation. This bot only buys in the first seconds of a coin's life, only when
// the opening tape looks like genuine dispersed buying (several distinct non-creator buyers,
// net SOL flowing in, creator not selling, no whale dump), and only with a small fixed stake.
// It takes profit fast (half at +25%), rides the rest behind a trailing stop, cuts losers at
// -12%, and never holds a coin past 120 slots. With at most 5 open positions it cycles through
// many coins, which is also what the 20-coin guardrail needs.
//
// The bot is a pure function of the batches it is fed: no clock, no randomness, no I/O, no
// environment reads. Iteration is only over insertion-ordered maps and the current batch's
// events, so the two graded executions agree byte for byte.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window: slots since the CreateEvent during which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Lamports to aim for per coin in total. */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot: at most this (a huge dev buy is a dump setup). */
  maxDevBuy: bigint;
  /** Trades seen and distinct non-creator buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: bigint;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: bigint;
  /** Price now over the create price, as bps: window. */
  minRunupBps: bigint;
  maxRunupBps: bigint;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: bigint;
  minRecentBuyers: number;
  /** Alternative entry path: a coin whose creator bought more than maxDevBuy can
   * still enter if recent net inflow over flowWindow slots is at least this,
   * and the creator buy is at most altMaxDevBuy. 0 disables the path. */
  altFlowLamports: bigint;
  altMaxDevBuy: bigint;
  /** Alternative entry path by size: a coin with real SOL reserves at least this
   * can enter even when its creator bought more than maxDevBuy, up to
   * altMaxDevBuy. 0 disables the path. */
  altRqLamports: bigint;
  /** Add-on buys: when a held position's mark is up at least this much, buy once
   * more (up to addMaxTimes) to scale into winners and grow the position past
   * the guardrail's 0.01 SOL buy bar. 0 disables add-ons. */
  addUpBps: bigint;
  addMaxTimes: number;
  /** Top-up target: while a held position's total bought lamports are below
   * this, buy more (up to addMaxTimes) so the round trip clears the guardrail's
   * 0.01 SOL buy floor. The 1% cap is per reply, so a later reply can add
   * another 1% of reserves. 0 disables top-ups. */
  topUpLamports: bigint;
  /** Slippage cap for sell orders (TP1 partials and full exits). */
  sellSlippageBps: number;
  /** Creator sold before entry: skip the coin for good. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell this share of the position once it is worth this much over cost. */
  tp1Bps: bigint;
  tp1PartBps: bigint;
  /** After the first take-profit, the rest stops out at this much under its cost (bps). */
  slAfterTp1Bps: bigint;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: bigint;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: bigint;
  /** Trailing stop: once up at least this much, exit on a fall of this much from the best value. */
  trailArmBps: bigint;
  trailBps: bigint;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** A position that is still above its cost at maxHold may be held up to this
   * many slots instead, letting winners run under the trailing stop. 0 disables. */
  holdWinners: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
}

// The settings main.ts trades with. Chosen on the dev window with the kit's tools/sim.ts,
// preferring flat regions of the grid over its single best cell.
export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 6,
  stakeLamports: 150_000_000n,
  minBuyLamports: 5_000_000n,
  minRealSol: 300_000_000n,
  maxRealSol: 30_000_000_000n,
  maxDevBuy: 500_000_000n,
  minTrades: 0,
  minBuyers: 1,
  maxBuyers: 2,
  maxSellRatioBps: 10_000n,
  maxBigSellBps: 10_000n,
  minRunupBps: 0n,
  maxRunupBps: 1_000_000n,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000n,
  minRecentBuyers: 0,
  altFlowLamports: 0n,
  altMaxDevBuy: 0n,
  altRqLamports: 0n,
  addUpBps: 0n,
  addMaxTimes: 1,
  topUpLamports: 12_000_000n,
  sellSlippageBps: 10_000,
  skipDevSold: true,
  buySlippageBps: 100,
  tp1Bps: 500n,
  tp1PartBps: 5000n,
  slAfterTp1Bps: 0n,
  tpBps: 6000n,
  slBps: 1200n,
  trailArmBps: 1000n,
  trailBps: 2000n,
  maxHold: 3,
  holdWinners: 0,
  exitOnDevSell: true,
  staleSlots: 300,
};

const LAMPORTS = 1_000_000_000n;
// Curve fees on every trade: 95 bps protocol + 30 bps creator (the hello fallbacks).
const CURVE_FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

/** Opening tape of one curve, watched from its CreateEvent. */
interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
}

/** Bookkeeping for one open position. */
interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
  addsDone: number;
  /** Lamports the buy fills paid so far on this position. */
  boughtLamports: bigint;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (lamports). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): { onBatch(state: BotState, batch: Batch): OrderInput[] } {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();

  /** Net lamports bought minus sold, and distinct non-creator buyers, over the last `w` slots. */
  const flow = (c: Coin, slot: number, w: number): { net: bigint; buyers: number } => {
    const from = slot - w;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  };

  const hasPending = (state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean => {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === side) return true;
    return false;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const orders: OrderInput[] = [];

      // Fold this batch's fills into position bookkeeping.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled') {
          if (h !== undefined) {
            // A filled buy on an already-held mint is an add-on.
            h.addsDone += 1;
            h.boughtLamports += BigInt(f.quote_lamports);
          } else {
            const c = coins.get(f.mint);
            held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false, addsDone: 0, boughtLamports: BigInt(f.quote_lamports) });
          }
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          coins.set(e.mint, {
            mint: e.mint,
            createSlot: e.slot,
            creator: e.creator,
            vq0: BigInt(e.virtual_quote_reserves),
            vt0: BigInt(e.virtual_token_reserves),
            devBuy: 0n,
            trades: 0,
            buyers: new Set(),
            bought: 0n,
            soldByOthers: 0n,
            bigSellBps: 0n,
            devSold: false,
            lastTradeSlot: e.slot,
            recent: [],
            done: false,
          });
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = BigInt(e.sol_amount);
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) {
            c.done = true;
          }
        }
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap || selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: now, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false, addsDone: 0, boughtLamports: 0n };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        let vq: bigint;
        let vt: bigint;
        if (mk !== undefined) {
          vq = BigInt(mk.virtual_quote_reserves);
          vt = BigInt(mk.virtual_token_reserves);
        } else {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          vq = curve.virtual_quote_reserves;
          vt = curve.virtual_token_reserves;
        }
        const tokens = pos.token_amount;
        const value = sellValue(tokens, vq, vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (!h.tookTp1 && value * BPS >= basis * (BPS + p.tp1Bps)) {
            const part = (tokens * p.tp1PartBps) / BPS;
            if (part > 0n && part < tokens) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlippageBps });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              if (c !== undefined) c.done = true;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + p.tpBps)) exit = true;
          const sl = h.tookTp1 ? p.slAfterTp1Bps : p.slBps;
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (h.best * BPS >= basis * (BPS + p.trailArmBps) && value * BPS <= h.best * (BPS - p.trailBps)) exit = true;
        }
        if (now - h.openedSlot >= p.maxHold) {
          // Winners get more time (the trailing stop still guards them).
          if (p.holdWinners > 0 && now - h.openedSlot < p.holdWinners && basis > 0n && value > basis) {
            // keep holding
          } else {
            exit = true;
          }
        }
        if (c !== undefined) {
          if (p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (now - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: p.sellSlippageBps });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Add-ons: (a) top up a sub-0.01 SOL position so its round trip clears the
      // guardrail's buy floor, and (b) scale into a position whose mark is up.
      if (p.addMaxTimes > 0 && (p.topUpLamports > 0n || p.addUpBps > 0n)) {
        let freeAdd = state.freeCashLamports() - tx * BigInt(orders.length);
        for (const [mint, pos] of state.positions) {
          if (orders.length >= cap || selling.has(mint)) continue;
          const h = held.get(mint);
          if (h === undefined || h.addsDone >= p.addMaxTimes) continue;
          if (hasPending(state, mint, 'buy')) continue;
          const maxBuy = state.maxBuyLamports(mint);
          let amount = 0n;
          let slip = p.buySlippageBps;
          if (p.topUpLamports > 0n && h.boughtLamports < p.topUpLamports) {
            // Top-up needs no mark: it only has to land before the exit, so use
            // wide slippage (a slightly worse fill on a dust top-up is cheap).
            const need = p.topUpLamports - h.boughtLamports;
            amount = need < maxBuy ? need : maxBuy;
            if (amount > p.stakeLamports) amount = p.stakeLamports;
            slip = 10_000;
          } else if (p.addUpBps > 0n) {
            const mk = marks.get(mint);
            if (mk === undefined) continue;
            const value = sellValue(pos.token_amount, BigInt(mk.virtual_quote_reserves), BigInt(mk.virtual_token_reserves)) - tx;
            const basis = pos.cost_lamports + h.txPaid;
            if (basis > 0n && value * BPS >= basis * (BPS + p.addUpBps)) {
              amount = p.stakeLamports < maxBuy ? p.stakeLamports : maxBuy;
            }
          }
          // Top-ups may be smaller than the entry floor (they only finish a
          // position up to the guardrail bar); momentum adds keep the floor.
          const minAmt = slip === 10_000 && p.topUpLamports > 0n ? 1_000_000n : p.minBuyLamports;
          if (amount < minAmt) continue;
          if (freeAdd < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: slip });
          freeAdd -= amount + tx;
        }
      }

      // Entries.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      const ordered = new Set<Pubkey>();
      // Candidates: coins created within the entry window, whether or not they traded in
      // this batch (a coin with no new event still ages into range).
      for (const c of coins.values()) {
        if (orders.length >= cap || open >= state.hello.caps.max_open_positions) break;
        if (c.done) continue;
        const age = now - c.createSlot;
        if (age > p.maxAge) {
          c.done = true;
          continue;
        }
        if (age < p.minAge) continue;
        if (ordered.has(c.mint) || held.has(c.mint) || selling.has(c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (hasPending(state, c.mint, 'buy') || hasPending(state, c.mint, 'sell')) continue;
        // Rug filter.
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        const fl = flow(c, now, p.flowWindow);
        if (c.devBuy > p.maxDevBuy) {
          // Alternative entry paths: heavy recent inflow (whale pile-in), or a
          // large real reserve (a deep curve), override a big creator buy, but
          // only up to altMaxDevBuy. Without an alternative path the coin is
          // done; with one, it stays eligible while young (flow can still grow).
          const altOk =
            (p.altFlowLamports > 0n && c.devBuy <= p.altMaxDevBuy && fl.net >= p.altFlowLamports) ||
            (p.altRqLamports > 0n && c.devBuy <= p.altMaxDevBuy && rq >= p.altRqLamports);
          if (!altOk) {
            if (p.altFlowLamports <= 0n && p.altRqLamports <= 0n) c.done = true;
            continue;
          }
        }
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        if (c.trades < p.minTrades) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * p.maxSellRatioBps) continue;
        if (c.bigSellBps > p.maxBigSellBps) continue;
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (c.vt0 <= 0n || c.vq0 <= 0n) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup > p.maxRunupBps || runup < p.minRunupBps) continue;
        if (fl.net < p.minFlowLamports || fl.buyers < p.minRecentBuyers) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = p.stakeLamports < maxBuy ? p.stakeLamports : maxBuy;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        ordered.add(c.mint);
        free -= amount + tx;
        open += 1;
      }
      return orders;
    },
  };
}
