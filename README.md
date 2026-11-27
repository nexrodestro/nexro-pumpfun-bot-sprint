# nexro-pumpfun-bot-sprint

[![make.fun](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/nexrodestro/nexro-pumpfun-bot-sprint/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/nexrodestro/nexro-pumpfun-bot-sprint/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

Pump.fun paper-trading bot for the make.fun competition
`u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed`
("Pump.fun Bot Sprint: Make Bot And Win"). Pot $2, top 2 ($1 / $1).
Deadline 2026-11-28T08:00:00Z (28 Nov 15:00 WIB). Ranked on net PnL over
6h of fresh pump.fun data recorded after entries close.

## Strategy: cross-surfer (rq-ladder rider, retuned)

- **Entry:** real SOL crosses upward through 8 with dispersed buyers
  (>=8 distinct, largest <=35% of buy SOL), buys >=55% of the last 40
  trades, net flow positive, creator never sold, price within 5% of its
  last-100-slot high.
- **Pyramid:** to 1.0 SOL at real-SOL rungs 16 / 32, while above water and
  above the last buy price.
- **Exits:** sell all at +22% take profit, -8% stop, trailing stop once
  +12% (exit on a 10% fall from peak), dump-flow / big-sell / stale exits,
  1500-slot max hold. Drawdown guard halts new entries at -25% equity.
- **Deterministic:** pure function of the batches — no clock, no randomness,
  no I/O. Two graded executions produce byte-identical action logs.

## Dev grade (frozen dev window, grade-local --driver process)

- Net PnL **+0.29 SOL**, max drawdown 3.1%, win rate 26.2%,
  126 round trips, 109 mints, 283 fills, fees 0.68 SOL.
- The parameter set is the H2 winner from the two sister sprints
  (TP22/SL08, 0.35/0.35/1.0 ladder, rungs 16/32, entry rq 8, fresh 300);
  the hold cap is 1500 slots, not 3000 (+0.29 vs +0.192 on this kit).
  The code is a clean-room rewrite with a byte-identical action log to
  the H2 reference on this kit's seed at hold 3000.
- Honest caveat: dev net leans on a few coins (top 3 made 29% of the
  gains; without them net PnL is -0.45 SOL). The final window is fresh
  data, so this is a diversified ticket, not a proven edge.

## Run

`main.ts` (Node 22) + `vendor/makefun-bot.ts` (kit SDK). Grade locally
with the kit: `node cli/makefun.mjs grade-local --kit . --bot <repo>
--driver process`.
