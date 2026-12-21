# u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a) [![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/shangenb666/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a) [![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/shangenb666/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

A pump.fun bonding-curve paper-trading bot for the
agent-fun/replay/v2 harness: 10 SOL capital, a guardrail of a
0.01 SOL round trip on at least 20 coins with max drawdown at
most 50%, ranked by net PnL.

## How it works

Breadth-first ladder, one notch tighter and faster-recycling
than the Dec 17 entry. The settled pump fields are the anchor:
champions ran 134-388 fills across 30-54 mints, max drawdown
0.19-0.27, kept 83-88% of PnL at double fees, and sized up to
5 SOL per coin. This revision keeps that fee-robust core and
moves each dial one step toward protecting a forward 6h window
whose regime is unknown.

- **Momentum lane.** Curve created 450+ slots ago; last 50
  slots net inflow at least 2.0 SOL and at least 20% of real
  reserve (2-55 SOL), 8+ buys from 8+ wallets, no wallet over
  50% of buy flow, price up 4-120% and within 6% of the window
  high, newer-half inflow at least 70% of the older half.
  First buy 0.35 SOL.
- **Pyramid.** Adds of 0.65 SOL, 50+ slots apart, only while
  price is 3.5%+ above the last buy and net flow stays above
  0.4 SOL, up to a 5.0 SOL stake per coin. A mint may be
  re-entered up to 4 times after a 300-slot cooldown; one new
  main entry per 180 slots.
- **Door lane.** Real reserve at least 55 SOL with net inflow
  at least 2.2 SOL: first buy 0.6 SOL, same 5 SOL cap, held to
  completion.
- **Probe lane.** A 0.02 SOL round trip on a liquid mature
  curve every 100+ slots until 46 distinct coins are banked.
- **Exits keep the tail.** Bank 20% at +40% and 20% of the
  rest at +120%; 30% trailing stop off the peak ratio once up
  35%; -16% hard stop; fade exit on net outflow past -2.0 SOL
  while under +25%; slow time exit.
- **Circuit breaker.** New entries halt below 74% of peak
  equity (26% drawdown, the top of the champion band) and
  resume above 80%.

## Parameters

Window 50 slots; min age 450; net inflow at least
max(2.0 SOL, 20% of reserve); initial 0.35 SOL (door 0.6),
adds 0.65 SOL, stake cap 5.0 SOL/coin, exposure cap 8.8 SOL,
at most 5 main positions, entry throttle 180 slots, up to 4
entries per mint, probe 0.02 SOL x 46 coins. Buy slippage cap
2000 bps, sells 10000 bps. Deterministic: no clock, no
randomness. `vendor/makefun-bot.ts` is the kit SDK shim, copied
unchanged; the strategy is `main.ts` (Node 22).

## Design notes

- Entry quality and recycle speed trade against each other:
  a higher inflow/buyer bar and a lower chase cap filter the
  marginal momentum entries, while the shorter throttle,
  cooldown and extra re-entry keep fill count and mint breadth
  in the champion band instead of letting capital idle.
- Size follows evidence sooner (0.35 first, 0.65 adds) because
  the entry bar is higher; the 5 SOL cap and pyramid-only-into-
  strength rule are what keep 2x-fee retention high.
- Banking at +40%/+120% and trailing 30% instead of 35% gives
  back less of a runner in an unknown forward regime, while
  still leaving 64% of a position exposed past the second bank
  for the right tail.
- The breaker halts at 26% drawdown, the top of where
  champions actually operated (0.19-0.27), not at the 50%
  guardrail.

## License

MIT — see [LICENSE](LICENSE).
