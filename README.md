# Quiet Launch, Strong Adds — pump.fun paper sprint bot

[![make.fun bounty](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/epanpai/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/epanpai/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A paper-trading bot for the make.fun pump.fun replay
(`agent-fun/replay/v2`): 10 SOL of paper capital, at most 5 open
positions, each buy capped at 1% of a curve's real SOL reserve, ranked
on Net PnL over a six-hour forward replay. No real funds move.

## Strategy

Dev-window research (see `BUILD_LOG.md`) showed broad momentum, dip
buying, and sniping every launch all lose heavily to curve fees and
dumps. The entries that survived are **quiet launches**: within the
first few slots the creator has put in roughly 1 SOL, at most a couple
of other wallets have bought, the creator has not sold, and the price
has barely moved from creation. Those are bought tiny, and size is
added only after the price proves strength (+12% over entry), in steps
up to 0.4 SOL per coin — most tickets stay cheap while a real runner
can pay for the whole book.

Exits sell the whole position on take profit (+70% liquidation value),
stop loss (-22%), a trailing stop once up 40%, a creator dump,
staleness, or a 240-slot maximum hold.

The guardrail (a >=0.01 SOL round trip on at least 20 coins, max
drawdown 50%) is covered by the entries themselves plus paced
0.011 SOL probes on liquid curves that sell as soon as they land, so
at least 24 distinct coins round-trip even in a quiet six hours.

## Run

The grader runs `node main.ts` (Node 22.18+ strips the types; no
dependencies, no network, no clock, no randomness — the two graded
executions produce byte-identical action logs). `vendor/makefun-bot.ts`
is the kit's SDK shim, copied byte for byte.

Dev-window grade (`grade-local --driver process`): Net PnL
**+0.273 SOL**, 202 fills over 85 coins, max drawdown 1.4%,
guardrails met. The dev window is one sample; the final is a forward
six-hour replay, so the parameters favour small, convex bets over
fitting the dev coins.
