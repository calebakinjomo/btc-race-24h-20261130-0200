# SurgeRider — a surge-momentum cbBTC bot

Entry for the make.fun bounty `btc-race-24h-20261130-0200` — race a BTC
trading bot live for 24 hours. Paper money only; the bot trades Coinbase
Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, long only, no
leverage, starting from $1,000 USDC.

## Strategy

Wait for a genuine surge, buy it nearly in full, let it run, and get out
before the chop takes the profit back.

- **Entry — surge:** the 25-bar return is at least **+60 bps**. Buys 99.9%
  of the cash. No EMA cross is required: on a choppy window the cross lags
  the surge by too long, and the 25-bar return alone is the cleaner trigger.
  No dip-buying and no breakout entries — both were backtested on the dev
  window and lose.
- **Exit — take profit:** **+300 bps** from the entry fill.
- **Exit — trailing stop:** **125 bps** under the best close since entry.
  Wider than the chop's usual 75–100 bps pullbacks, so a real surge is not
  shaken out by noise (a 75 bps trail was tested and turns the winning
  trade into a loss).
- **Exit — hard stop:** **−75 bps** from the entry fill.
- **Cooldown:** no new buy within **90 bars** of a sell, so the bot cannot
  immediately re-buy the peak it just exited.
- **Endgame:** no new buys once 1,320 bars have closed (the last two hours);
  anything still held is sold at the last close by the harness.

## Why this shape

The dev window (1,440 one-minute cbBTC bars, Nov 28–29 2026) is flat
overall — +15 bps from first close to last — but hides four sharp surges
inside a 442 bps range, including a −187 bps mid-window dip that recovers
+107 bps in an hour and a two-hour climb of +182 bps. Slow trend filters
(EMA crosses) barely fire here and buy-and-hold loses to costs, while the
25-bar momentum trigger catches the start of the big recovery at the dip's
bottom and rides it for +300 bps. A full-size round trip costs ~26 bps
(4 bps fee + 2 bps slippage + pool impact per leg), so every trade must
catch a move well larger than that — and this one does.

## Dev-window result (local grade, kit harness)

- **Net PnL: +$32.35** (return +3.24%)
- 2 trades, 1 round trip (buy bar 794 at $58,675, sell bar 1241 at $60,696,
  held 447 bars), win rate 100%
- Max drawdown 0.84% (84 bps), fees $0.81
- Guardrails met: ≥1 trade, drawdown ≤ 25%

## Running

The bot speaks `agent-fun/bars-replay/v1` (see `vendor/makefun-bars.ts`,
the kit's SDK shim, copied byte for byte). It runs under Node 22 as
`node main.ts`. All decisions are pure functions of the bars the harness
sends, in integer bigint maths — no clock, no environment, no randomness —
so two runs on the same data decide identically.

## Files

- `main.ts` — the bot
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim (vendored)
- `LICENSE` — MIT
