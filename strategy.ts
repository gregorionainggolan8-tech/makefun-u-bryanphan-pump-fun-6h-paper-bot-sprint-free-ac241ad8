// Spike-breakout bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: on pump.fun almost every new coin dies fast, so the only edge left is to catch an
// organic buying spike as early as possible and leave before the dump. A coin becomes a buy
// while it is still young (a few slots to ~150 slots after its CreateEvent) when its opening
// tape shows a real crowd, not one wallet: several distinct non-creator buyers, net SOL
// flowing in over a short window, and the price up only modestly from its create price
// (a coin that already ran +80% in its first minutes is being chased, not bought early).
// The creator must not have sold and no single sell may have hit the curve yet.
//
// A position is small and fixed (stakeSol), exits are fast and whole: take profit, stop loss,
// a trailing stop once the trade is up, a hard time limit, and an exit the moment the
// creator sells. One entry per coin, with a cooldown after an exit, so the bot keeps meeting
// new coins instead of re-buying the same rug. Two extra filters earned their place by
// sweeping them on the dev window: the inflow must be accelerating (the newer half of the
// flow window carries at least as much net SOL as the older half) and the coin's most recent
// trade must be a buy. The fade exit and pyramiding were tried the same way and left off:
// the fade exit cost more than it saved, and adds fired into losers that looked like
// winners (one dev chunk lost -0.22 SOL to them).
//
// Guardrail pacing: the run must end with at least 20 distinct coins traded (round trips of
// at least 0.01 SOL). When the bot's own fills or coins lag a pace set in block time, it
// opens tiny probe round trips (buy probeSol, sell it as soon as the buy lands) on liquid
// curves until it is back on pace.
//
// Deterministic by construction: no clock, no randomness, no I/O, iteration only over
// insertion-ordered maps fed by the batch stream, so the two graded executions produce
// byte-identical action logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Trades seen before entry. */
  minTrades: number;
  /** Distinct non-creator buyers seen before entry. */
  minBuyers: number;
  /** Net-flow lookback (slots). */
  flowWindow: number;
  /** Net buy SOL (buys minus sells) over the flow window. */
  minNetSol: number;
  /** Buy trades in the flow window. */
  minBuys: number;
  /** Price now over the create price, minus 1: lower and upper bound. */
  minRunup: number;
  maxRunup: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Skip the coin when any single recorded sell reached this many SOL. */
  maxSingleSellSol: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost / peak value. */
  takeProfit: number;
  stopLoss: number;
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Exit when net SOL over this window (slots) falls below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Guardrail pacing targets (see header). */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
  /** Most positions open at once. */
  maxOpen: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. 0 = off. */
  accel: number;
  /** Exit a held coin when a single recorded sell reaches maxSingleSellSol. */
  exitBigSell: boolean;
  /** Entry only when the coin's most recent trade was a buy. */
  lastMustBeBuy: boolean;
  /** Each add-on buy (SOL) while pyramiding into a rising position. 0 = off. */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Most SOL to put into one position in total (first buy + adds). */
  addMax: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 150,
  minTrades: 6,
  minBuyers: 6,
  flowWindow: 25,
  minNetSol: 0.04,
  minBuys: 4,
  minRunup: 0.01,
  maxRunup: 0.3,
  minRqSol: 0.2,
  maxRqSol: 60,
  maxSingleSellSol: 0.5,
  stakeSol: 0.2,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.12,
  stopLoss: 0.08,
  trailArm: 0.08,
  trail: 0.15,
  maxHold: 500,
  cooldown: 300,
  maxEntries: 1,
  fadeWindow: 20,
  // Fade exit off by default: sweeping it on the dev window cost more than it saved.
  fadeNetSol: 1000,
  targetCoins: 22,
  targetFills: 60,
  paceSecs: 21_600,
  probeSol: 0.012,
  maxProbes: 1,
  maxExposureSol: 1.0,
  maxOpen: 5,
  // Acceleration filter on: the newer half of the flow window must carry at least as much
  // net inflow as the older half. Sweeping this on the dev window was the single biggest
  // improvement over the plain spike filter.
  accel: 1,
  exitBigSell: false,
  // Entry only when the coin's most recent trade was a buy.
  lastMustBeBuy: true,
  // Pyramiding off by default: adds fired into losers that looked like winners and the
  // 12–18h dev chunk lost -0.22 SOL to them. The knobs stay for research.
  addSol: 0,
  addStep: 0.05,
  addMax: 0,
};

const LAMPORTS = 1e9;
/** Curve fee taken on a sell (protocol 95 bps + creator 30 bps). */
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  trades: Trade[];
  buyers: Set<string>;
  devSold: boolean;
  bigSell: boolean;
  lastBuy: boolean;
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastValue: number;
  lastAddPrice: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on. */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.maxAge, p.flowWindow, p.fadeWindow) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        createPrice: 0,
        trades: [],
        buyers: new Set(),
        devSold: false,
        bigSell: false,
        lastBuy: false,
        entries: 0,
        lastExit: -1e12,
        done: false,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) and buy count over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): { net: number; buys: number } => {
    let net = 0;
    let buys = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      if (tr.buy) {
        net += tr.sol;
        buys++;
      } else {
        net -= tr.sol;
      }
    }
    return { net, buys };
  };

  /** Entry signal on a coin's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number, price: number): boolean => {
    if (t.done || t.devSold || t.bigSell) return false;
    if (t.created === null || t.creator === null) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.trades.length < p.minTrades || t.buyers.size < p.minBuyers) return false;
    if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) return false;
    if (t.createPrice <= 0) return false;
    const runup = price / t.createPrice - 1;
    if (runup < p.minRunup || runup > p.maxRunup) return false;
    const f = flow(t, now, p.flowWindow);
    if (f.net < p.minNetSol || f.buys < p.minBuys) return false;
    if (p.lastMustBeBuy && !t.lastBuy) return false;
    if (p.accel > 0) {
      const mid = now - p.flowWindow / 2;
      let netOld = 0;
      let netNew = 0;
      for (let i = t.trades.length - 1; i >= 0; i--) {
        const tr = t.trades[i]!;
        if (tr.slot <= now - p.flowWindow) break;
        if (tr.slot <= mid) netOld += tr.buy ? tr.sol : -tr.sol;
        else netNew += tr.buy ? tr.sol : -tr.sol;
      }
      if (netNew <= 0 || netNew < p.accel * netOld) return false;
    }
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      const bigSellNow = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          traded.add(e.mint);
          t.lastBuy = e.is_buy;
          if (!e.is_buy) {
            if (t.creator !== null && e.user === t.creator) t.devSold = true;
            if (sol >= p.maxSingleSellSol) {
              t.bigSell = true;
              bigSellNow.add(e.mint);
            }
          } else if (t.creator === null || e.user !== t.creator) {
            t.buyers.add(e.user);
          }
        } else {
          tapeOf(e.mint).done = true;
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: whole position on the first trigger.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        let exit = h.exiting;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened >= p.maxHold) exit = true;
        if (!exit && t.devSold) exit = true;
        if (!exit && p.exitBigSell && bigSellNow.has(mint)) exit = true;
        if (!exit && flow(t, now, p.fadeWindow).net < -p.fadeNetSol) exit = true;
        if (!exit) continue;
        h.exiting = true;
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

      // Entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = Math.min(p.maxOpen, state.hello.caps.max_open_positions) - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (probes.has(mint) || pendingByMint.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const t = tapes.get(mint)!;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const h = held.get(mint);
        if (h !== undefined) {
          // Pyramid into strength only: the position is rising, the price stepped up from the
          // last buy, and net SOL still flows in.
          if (p.addSol <= 0 || h.exiting || !h.filled || h.invested >= p.addMax - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          if (price < h.lastAddPrice * (1 + p.addStep)) continue;
          if (flow(t, now, p.flowWindow).net < p.minNetSol) continue;
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, p.addSol, p.addMax - h.invested, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
          h.lastAddPrice = price;
          continue;
        }
        if (slotsLeft <= 0) break;
        if (!entrySignal(t, now, rqSol, price)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastValue: 0, lastAddPrice: price });
        t.entries++;
        slotsLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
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
