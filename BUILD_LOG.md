# Build log — Pump.fun Paper Sprint ($2, top 10 paid)

Competition: `u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c`
Harness: pumpfun-replay/v2 (`agent-fun/replay/v2`), 10 SOL paper,
max 5 open positions, buy cap 1% of real reserve per reply, latency
2 slots, curve fee ~1.25% per side plus 0.000105 SOL tx fee per order.
Guardrails: >=0.01 SOL round trip on >=20 coins, max drawdown 50%.
Prize only if Net PnL > 0. Final: 6 hours of chain data recorded
after entries close (deadline 2026-12-13T18:10Z), so the strategy
must generalise; the dev window is a frozen 24h sample
(128,058 events, 1,222 creates).

## What was tried

1. **Mature-curve momentum + pyramiding** (age >=450 slots, 40-slot
   flow window, net inflow >=0.8 SOL, broad buyers, price near high;
   initial 0.06 SOL, adds 0.25 SOL to 2.2 SOL stake).
   Dev grade: **-3.995 SOL**, 618 fills / 84 coins, win rate 12%,
   fees 1.43 SOL curve + 0.066 tx. Buying strength late is buying
   the top; fees eat the book.

2. **Kit pilot baselines, same dev grade** for calibration:
   momentum -9.58 SOL (drawdown guardrail missed), reversion
   -3.91 SOL, sniper -0.464 SOL, equal-weight -0.019 SOL
   (guardrail missed, only 5 coins). Sniping launches fast and
   small is the least-bad family.

3. **Own simulator** over the dev dataset (approximate fills:
   decision slot +2, exact-in curve math, 1.25% fee, tx fee;
   validated against the sniper pilot: sim -0.489 vs grade
   -0.464 SOL). Sweeps over entry filters, exits, sizing, and
   6-hour quarters of the dev window:
   - Probe-only (24 tiny round trips, nothing else): -0.013 SOL.
     That is the bar any real strategy must beat, and it shows
     most trading here has negative expectancy after fees.
   - Sniping every launch, or with loose filters (many buyers,
     runup >15%): -0.25 to -0.7 SOL. Bundled launches dump.
   - **Quiet launches** (age <=8 slots, real reserve 1-30 SOL,
     <=3 non-creator buyers, creator not sold, runup 0-10%):
     ~55 tickets per 24h at ~0.012 SOL each (the 1% cap binds),
     near break-even before adds, and the only family whose
     per-ticket loss stayed small in every quarter.
   - Dip buying and mature momentum, even strict: -0.06 to
     -0.47 SOL. Adds into strength help only when gated on a
     clear price rise (+12% over entry); ungated pyramiding
     multiplies losses.
   - Longer holds with asymmetric exits (TP +60-100%, SL ~-20%,
     hold 180-300 slots) beat fast flips (TP +15%, hold 10).

## Final bot

Quiet-launch entries, tiny first buy, adds of 0.08 SOL every
>=7 slots only while price >= entry x1.12, max 0.4 SOL per coin,
2 SOL total exposure. Exits: TP value >=1.7x cost, SL <=0.78x,
trailing stop (arm 1.4x, keep 68% of peak), creator dump
>=0.3 SOL, stale 500 slots, max hold 240 slots. Paced 0.011 SOL
probes on liquid curves guarantee >=24 distinct round trips.

Dev grade (`grade-local --driver process --worktree`):
**Net PnL +0.272546254 SOL**, 202 fills over 85 coins, 85 round
trips, win rate 12.9%, max drawdown 0.0137, guardrails met,
regrade reproduced byte for byte. Top 3 coins made 98% of gains
(without them -0.14 SOL) — the book is deliberately convex:
many cheap tickets, a few runners pay for everything. That
concentration is the point for a top-10, beat-cash prize, and
the small stake keeps a bad final window near -0.1 SOL rather
than several SOL.
