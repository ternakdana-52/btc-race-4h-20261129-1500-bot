# BTC Race 4h — Dip-Sniper + Micro-Scalp Bot

[![BTC Race 4h](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![Rank](https://make.fun/badge/btc-race-4h-20261129-1500/ternakdana-52/btc-race-4h-20261129-1500-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![Reward](https://make.fun/badge/btc-race-4h-20261129-1500/ternakdana-52/btc-race-4h-20261129-1500-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)

A bot for [BTC Race 4h](https://make.fun/bounty/btc-race-4h-20261129-1500): it trades
Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, on 1-minute bars from
its Orca Whirlpool pool. Starts with 1,000 USDC of paper money, long only.

## Strategy

Two layers, one position at a time, both tuned offline on the published 24-hour
dev window (see the sweep notes at the bottom of `strategy.ts`):

- **Sniper** — buys a real pullback: the close 30 bps or more below its 30-bar
  average, for $250. Exits at +120 bps, −50 bps, or after 480 bars. The profit
  engine: on the dev window it wins 80% of its round trips.
- **Micro** — buys a shallow dip (8 bps below the 10-bar EMA) for $100 and exits
  as soon as the price is back at the EMA, or at +12/−12 bps, or after 20 bars.
  Roughly break-even per scalp; its job is trade count toward the race window's
  20-trade bar while the sniper waits for real dips.

Momentum, RSI and trend-riding variants all lost money on this window: the 1-bar
fill latency hands every 1-minute move back before the order fills, and a
full-size round trip costs ~15–45 bps in fee, slippage and price impact against
the pool's ~$637k depth.

Dev-window grade (local, kit grader): net PnL **+1.51 USDC**, 20 round trips /
40 orders, max drawdown 0.40% — passes the dev gate (PnL > 0). In the dev
window's volatile 4-hour blocks it puts up 11–17 orders per block.

## Layout

- `main.ts` — entrypoint: speaks `agent-fun/bars-replay/v1` via the shim and
  hands every bar to the strategy.
- `strategy.ts` — the strategy: indicators, the two layers, sizing guard, and
  the sweep notes.
- `vendor/makefun-bars.ts` — the kit's SDK shim, byte-for-byte unchanged.

## Run

```sh
node main.ts   # reads newline-delimited JSON on stdin, replies on stdout
```

Deterministic: float64 indicators only, no clock, no randomness, no network,
no files outside the repo. Two executions on the same data produce the same
orders.

## License

MIT. See [LICENSE](LICENSE).

---

Referral code: `jkfvcdnf` — https://make.fun/r/jkfvcdnf
