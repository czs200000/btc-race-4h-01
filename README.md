# Dip-Reversion Scalper — BTC 4h Race

[![make.fun · btc-race-4h-20261202-1000](https://make.fun/badge/btc-race-4h-20261202-1000.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261202-1000/czs200000/btc-race-4h-01/rank.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261202-1000/czs200000/btc-race-4h-01/reward.svg)](https://make.fun/bounty/btc-race-4h-20261202-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261202-1000)

A trading bot for the [BTC scalp race on 1-minute bars](https://make.fun/competitions/btc-race-4h-20261202-1000) ($105 in USDC). It trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, with $1,000 of paper money.

## Strategy

Dip-reversion, measured on the published 24h dev window — never chasing a rise:

- **Crash dip (core):** when the 1-bar return is ≤ −15 bps *and* the 5-bar return is ≤ −20 bps, buy a $200 slice. Exit at +90 bps, −60 bps, or after 60 bars. On the dev window, sharp 1-bar drops are followed by about +20 bps over the next 60 bars on average.
- **Dip scalp (churn):** when the 5-bar return is ≤ −30 bps, buy a $100 slice. Exit at +25 bps, −30 bps, or after 10 bars. Keeps the trade count up.
- **Sizing:** slices stay small ($100–200) because a full-size round trip costs ~26 bps in fees, slippage and impact, while a $100–200 slice pays only ~14–16 bps. At most 2 slices are open at once (max $300 exposure). Slices are sold oldest-first when any slice's exit fires.
- **Never long a rise:** after a 10-bar rise of 40 bps the dev window falls ~33 bps over the next 20 bars on average, so the bot holds no momentum entries at all.

Everything is a pure function of the bars the harness sends (BigInt math only, no clock, no randomness), so two runs agree exactly.

## Layout

- `main.ts` — the bot (Node 22, type-stripped TypeScript; run as `node /bot/main.ts`)
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, copied byte-for-byte
- `LICENSE` — MIT
- `.makefun/owner.json` — the entry wallet

## Local grade

From the unpacked kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

Dev-window result (official local grade, process driver): **net PnL +$5.70, 59 trades, max drawdown 0.33%**, deterministic (two runs reproduced byte-for-byte).
