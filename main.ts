// Dip-reversion scalper for the BTC 4h race (agent-fun/bars-replay/v1).
//
// Idea, from the dev window's own statistics (never from another bot):
//   - 1-minute cbBTC returns mean-revert after sharp drops: after a 1-bar
//     fall of 15 bps the next 60 bars average about +20 bps, and after a
//     5-bar fall of 25 bps the next 10 bars average about +13 bps.
//   - The same data says the reverse: after a 10-bar rise of 40 bps the
//     next 20 bars average about -33 bps. So this bot never chases a rise;
//     it only buys dips, and it sells into the bounce.
//   - A full-size round trip costs about 26 bps (4 fee + 2 slippage + ~7
//     impact per side), so small trades must be cheap: slices are $100-200,
//     where impact is only ~1-2 bps and a round trip costs ~14-16 bps.
//   - Two slice kinds share at most 2 open slices:
//       core  ("crash dip"): 1-bar <= -15 bps AND 5-bar <= -20 bps; $200;
//             exit at +90 bps, -60 bps, or 60 bars. Rare, high conviction.
//       churn ("dip scalp"): 5-bar <= -30 bps; $100; exit at +25 bps,
//             -30 bps, or 10 bars. Frequent, keeps the trade count up.
//   - Slices are sold oldest-first when their own exit fires. A slice whose
//     value fell under the $100 minimum notional is sold by emptying the
//     whole position instead (the harness allows that).
//
// Everything is a pure function of the bars the harness sent: BigInt math
// only, no clock, no environment, no randomness, so two runs agree.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- money, in micro-USDC (quote units) ------------------------------------
const CORE_SIZE = 200_000_000n; // $200 per core slice
const CHURN_SIZE = 100_000_000n; // $100 per churn slice
const MIN_NOTIONAL = 100_000_000n; // $100: the harness's minimum
const MAX_SLICES = 2;
const MAX_SLIPPAGE_BPS = 150; // wide: 1-minute gaps are tiny; this only guards absurd fills

// --- signals, in basis points ----------------------------------------------
const CORE_DIP_1B = -15n; // 1-bar return at most -15 bps
const CORE_DIP_5B = -20n; // ... and 5-bar return at most -20 bps
const CORE_TP = 90n;
const CORE_STOP = -60n;
const CORE_HOLD = 60; // bars
const CHURN_DIP_5B = -30n; // 5-bar return at most -30 bps
const CHURN_TP = 25n;
const CHURN_STOP = -30n;
const CHURN_HOLD = 10; // bars

interface Slice {
  qty: bigint; // asset units at the symbol's qty_scale
  cost: bigint; // fill price per unit, at the symbol's price_scale
  entrySeq: number; // batch seq in which the buy filled
  tpBps: bigint;
  stopBps: bigint;
  maxHold: number;
}

interface PendingBuy {
  tpBps: bigint;
  stopBps: bigint;
  maxHold: number;
}

/** Return of `now` over `prev`, in bps, truncated toward zero (BigInt). */
function retBps(now: bigint, prev: bigint): bigint {
  return ((now - prev) * 10_000n) / prev;
}

let symbol = 'CBBTC';
const closes: bigint[] = [];
const slices: Slice[] = [];
const pendingBuys = new Map<string, PendingBuy>();
let orderNo = 0;

function nextClientId(prefix: string): string {
  orderNo += 1;
  return `${prefix}${orderNo}`;
}

/** Fold this batch's fills into the slice book. */
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== symbol) continue;
    if (fill.side === 'buy') {
      const mode = pendingBuys.get(fill.client_id);
      pendingBuys.delete(fill.client_id);
      if (fill.status !== 'filled' || mode === undefined) continue;
      slices.push({
        qty: BigInt(fill.qty),
        cost: BigInt(fill.price),
        entrySeq: batch.seq,
        tpBps: mode.tpBps,
        stopBps: mode.stopBps,
        maxHold: mode.maxHold,
      });
    } else {
      // A sell fill removes quantity oldest-first, matching the decision.
      let remaining = BigInt(fill.qty);
      if (fill.status !== 'filled') continue;
      while (remaining > 0n && slices.length > 0) {
        const first = slices[0]!;
        const take = remaining < first.qty ? remaining : first.qty;
        first.qty -= take;
        remaining -= take;
        if (first.qty <= 0n) slices.shift();
      }
    }
  }
}

/** Total quantity currently held, across slices. */
function totalQty(): bigint {
  let total = 0n;
  for (const s of slices) total += s.qty;
  return total;
}

await runBars({
  onHello(state: BarsState): void {
    const first = state.hello.symbols[0];
    if (first !== undefined) symbol = first.symbol;
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    applyFills(batch);

    const close = state.close(symbol);
    if (close === null) return [];
    closes.push(close);
    if (state.warmingUp) return [];

    // --- exits: when any slice's rule fires, sell the oldest slice --------
    // (Fills remove quantity oldest-first, so the sale always takes the
    // oldest slice; the firing slice only decides the timing.)
    let fire = false;
    for (const slice of slices) {
      const r = retBps(close, slice.cost);
      const held = state.seq - slice.entrySeq;
      if (r >= slice.tpBps || r <= slice.stopBps || held >= slice.maxHold) {
        fire = true;
        break;
      }
    }
    if (fire) {
      const oldest = slices[0]!;
      const value = state.value(symbol, oldest.qty);
      if (value >= MIN_NOTIONAL) {
        return [{ side: 'sell', symbol, qty: oldest.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextClientId('s') }];
      }
      // Too small to sell alone: empty the whole position instead.
      const all = totalQty();
      if (all > 0n) {
        return [{ side: 'sell', symbol, qty: all, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextClientId('s') }];
      }
      return [];
    }

    // --- entries: at most MAX_SLICES open (counting buys still in flight) -
    const openCount = slices.length + pendingBuys.size;
    if (openCount >= MAX_SLICES) return [];
    if (closes.length < 6) return [];

    const c0 = closes[closes.length - 1]!;
    const c1 = closes[closes.length - 2]!;
    const c5 = closes[closes.length - 6]!;
    const r1 = retBps(c0, c1);
    const r5 = retBps(c0, c5);

    // Core first: a sharp 1-bar crash inside a 5-bar slide.
    if (r1 <= CORE_DIP_1B && r5 <= CORE_DIP_5B) {
      if (state.cash >= CORE_SIZE) {
        const id = nextClientId('b');
        pendingBuys.set(id, { tpBps: CORE_TP, stopBps: CORE_STOP, maxHold: CORE_HOLD });
        return [{ side: 'buy', symbol, notional_quote_units: CORE_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
      }
      return [];
    }

    // Churn: any deep 5-bar dip, smaller size, quicker exit.
    if (r5 <= CHURN_DIP_5B) {
      if (state.cash >= CHURN_SIZE) {
        const id = nextClientId('b');
        pendingBuys.set(id, { tpBps: CHURN_TP, stopBps: CHURN_STOP, maxHold: CHURN_HOLD });
        return [{ side: 'buy', symbol, notional_quote_units: CHURN_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
      }
    }
    return [];
  },
});
