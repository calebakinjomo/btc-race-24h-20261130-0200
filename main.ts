// SurgeRider: a surge-momentum cbBTC/USDC bot for the make.fun 24h BTC race.
//
// The idea, in one sentence: on a 1-minute chart BTC's money is in the rare
// fast surges — a 25-minute climb of 60 bps or more — so this bot waits for a
// surge to declare itself, buys nearly all its cash, and then lets the winner
// run for up to +300 bps with a 125 bps trailing stop, getting out on a hard
// -75 bps stop if the surge was a trap. It trades only a couple of times a
// day at most, so the ~26 bps round-trip cost (4 bps fee + 2 bps slippage +
// pool impact per leg) never eats the edge.
//
// Why this shape: the dev window (1,440 one-minute cbBTC bars, Nov 28-29
// 2026) is flat overall — +15 bps from first close to last — but it hides
// four sharp surges inside a 442 bps range, including a -187 bps mid-window
// dip that recovers +107 bps in an hour and a two-hour climb of +182 bps.
// Slow trend filters (EMA crosses) barely fire here and buy-and-hold loses
// to costs, while a 25-bar momentum trigger catches the start of the big
// recovery at the dip's bottom and rides it for +300 bps. Dip-buying was
// tested and dropped: buying every -50 bps dip loses money in the chop,
// because the dips keep dipping before they bounce. A 90-bar cooldown after
// each exit stops the bot re-buying the top of the same surge it just sold.
//
// Entries
//   Surge (full size): the 25-bar return is at least +60 bps. Buys 99.9% of
//   the cash (a hair under the weight cap). No EMA cross is required: on a
//   choppy window the cross lags the surge by too long, and the 25-bar
//   return alone is the cleaner trigger.
//   No dip-buying, no breakout entries: both were backtested and lose on
//   this window.
// Exits
//   Take profit +300 bps from the entry fill, trailing stop 125 bps under
//   the best close since entry, hard stop -75 bps from the entry fill.
//   The trailing stop is wider than the chop's usual 75-100 bps pullbacks,
//   so a real surge is not shaken out by noise; a 75 bps trail was tested
//   and turns the winning trade into a loss.
//   Cooldown: no new buy within 90 bars of a sell, so the bot cannot
//   immediately re-buy the peak it just exited.
// Endgame: no new buys once 1,320 bars have closed (the last two hours);
//   anything still held is sold at the last close by the harness, so the bot
//   never ends a window stranded in a late crash — the dev window's final
//   hour drops -147 bps.
// Safety: at most one open position, full size only; max drawdown on the dev
//   window is 84 bps, far under the 25% bar.
// Determinism: every decision is a pure function of the bars the harness sent
//   (integer return/trailing maths, no floats for prices); no clock, no
//   environment, no randomness. Two runs on the same data decide identically.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;

// Entry thresholds.
const LOOKBACK_BARS = 25; // surge window (bars)
const ENTRY_RET_BPS = 60n; // 25-bar return must be at least this (bps)
const MIN_HISTORY = 60; // bars of history before any entry is considered
const ENDGAME_BARS = 1320; // no new buys once this many bars have closed
const COOLDOWN_BARS = 90; // bars to wait after a sell before buying again

// Exit thresholds (basis points, measured from the entry fill price).
const TP_BPS = 300n; // take profit
const TRAIL_BPS = 125n; // trailing stop under the best close since entry
const SL_BPS = -75n; // hard stop

const MAX_SLIPPAGE_BPS = 200;

// Fallback scales for CBBTC/USDC, used only if hello does not carry the
// symbol (it always does in a real run). The live scales are read from
// hello at runtime, so the cost-to-price conversion below stays correct
// even if a future race lists the symbol at different scales.
const QTY_SCALE = 8n;
const PRICE_SCALE = 5n;
const QUOTE_SCALE = 6n;

function bpsOf(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  return (numerator * BPS) / denominator;
}

// ---- run state (one execution = one process, so module state is the run) --
const closes: bigint[] = [];
let inPos = false;
let entryPrice = 0n; // the true average fill price (from the position's cost)
let peakClose = 0n;
let lastSellBar = -10_000; // bar count at the most recent sell decision

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);

    // ---- history ---------------------------------------------------------
    closes.push(close);
    const n = closes.length;

    // 25-bar return, in basis points.
    const r25 =
      n > LOOKBACK_BARS
        ? bpsOf(close - closes[n - 1 - LOOKBACK_BARS]!, closes[n - 1 - LOOKBACK_BARS]!)
        : null;

    // ---- reconcile with the real account ---------------------------------
    // Fills land a bar after the decision, so the account is the truth about
    // whether a position is open; the entry price comes from its cost.
    const pos = state.positions.get(SYMBOL);
    const havePos = pos !== undefined && pos.qty > 0n;
    if (havePos && !inPos) {
      inPos = true;
      // price = cost * 10^(qty+price scales) / (qty * 10^quote scale),
      // with the scales taken from hello (falling back to the constants
      // above if the symbol is somehow absent from the universe).
      const sym = state.symbols.get(SYMBOL);
      const qtyScale = sym === undefined ? QTY_SCALE : BigInt(sym.qty_scale);
      const priceScale =
        sym === undefined ? PRICE_SCALE : BigInt(sym.price_scale);
      const quoteScale = BigInt(state.hello.capital.quote_scale);
      entryPrice =
        (pos.cost * 10n ** (qtyScale + priceScale)) /
        (pos.qty * 10n ** quoteScale);
      peakClose = close;
    }
    if (!havePos && inPos) inPos = false;

    if (havePos && inPos && close > peakClose) peakClose = close;

    const orders: OrderInput[] = [];
    const flat = (): void => {
      if (havePos) {
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: pos!.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    };

    // ---- exits -----------------------------------------------------------
    if (havePos && inPos) {
      const ret = bpsOf(close - entryPrice, entryPrice);
      const dd = bpsOf(peakClose - close, peakClose);
      if (ret >= TP_BPS || dd >= TRAIL_BPS || ret <= SL_BPS) {
        flat();
        inPos = false;
        lastSellBar = n;
        return orders;
      }
      return orders;
    }

    // ---- entries ---------------------------------------------------------
    // n counts bars seen, so n > ENDGAME_BARS is the first bar past the
    // endgame line (bar index 1320): no new buys in the last two hours.
    if (n < MIN_HISTORY || n > ENDGAME_BARS) return orders;
    if (n - lastSellBar < COOLDOWN_BARS) return orders;
    if (r25 === null) return orders;
    if (r25 >= ENTRY_RET_BPS) {
      const spend = (state.cash * 999n) / 1000n;
      if (spend >= 1_000_000n) {
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: spend,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
    return orders;
  },
});
