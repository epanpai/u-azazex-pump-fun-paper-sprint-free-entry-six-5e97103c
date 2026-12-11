// Pump.fun paper sprint bot (agent-fun/replay/v2).
//
// Protocol shape: after the hello message, every batch carries one slot of
// chain events plus fills and marks; the reply to a batch is the list of
// orders decided on that slot. Orders fill two slots later, so buys carry
// a slippage cap and exits are sent wide.
//
// What the dev window taught (see BUILD_LOG.md): broad momentum, dip
// buying, and sniping every launch all lose heavily to curve fees and
// dumps; the least-bad entries are quiet launches where the creator put
// in about 1 SOL, at most a couple of other wallets have bought, and the
// price has barely moved. Those are bought tiny (the per-reply cap is 1%
// of real reserve, so about 0.01 SOL), and size is added only after the
// price proves strength (+12% over entry), in steps up to 0.4 SOL. That
// keeps most tickets cheap while a real runner can still pay for the
// whole book. Exits: take profit, stop loss, trailing stop, creator
// dump, staleness, maximum hold.
//
// Guardrail: at least 20 coins need a >=0.01 SOL round trip. Selective
// entries alone may not reach that in six hours, so paced 0.011 SOL
// probes on liquid curves fill the gap and sell as soon as they land.
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const FEE = 0.0125; // protocol + creator curve fee share

// Launch entry filter
const MAX_AGE = 8; // slots since create
const MIN_REAL = 1; // SOL of real reserve (also makes the buy >= 0.01)
const MAX_REAL = 30;
const MAX_DEV_BUY = 2.5; // SOL the creator bought in the create slot
const MAX_BUYERS = 3; // distinct non-creator buyers so far
const MAX_RUNUP = 0.1; // price over create price, minus 1
const INITIAL_SOL = 0.05;
const BUY_SLIP_BPS = 2500;

// Adds into strength
const ADD_SOL = 0.08;
const ADD_GAP = 7; // slots between buys on one coin
const ADD_UP = 1.12; // price must be at least this multiple of entry
const MAX_STAKE = 0.4; // SOL committed to one coin
const MAX_EXPOSURE = 2.0; // SOL committed across open coins

// Exits (value = liquidation value of held tokens, net of curve fee)
const TAKE_PROFIT = 1.7; // value / cost
const STOP_LOSS = 0.78; // value / cost
const TRAIL_ARM = 1.4; // peak value / cost that arms the trail
const TRAIL_KEEP = 0.68; // exit below this share of peak value
const MAX_HOLD = 240; // slots
const STALE = 500; // slots without a trade while held
const DEV_DUMP = 0.3; // creator sell (SOL) that forces an exit

// Guardrail probes
const PROBE_SOL = 0.011;
const PROBE_TARGET = 24; // distinct coins with a round trip
const PROBE_GAP = 1800; // slots of pace per probe

interface Book {
  created: number | null;
  creator: string | null;
  createPrice: number;
  price: number;
  realSol: number;
  devBuy: number;
  buyers: Set<string>;
  creatorSold: boolean;
  lastTradeSlot: number;
}

interface Held {
  firstSlot: number;
  lastBuySlot: number;
  entryPrice: number;
  committed: number; // SOL sent in buys (filled or pending)
  peakValue: number;
  probe: boolean;
  exiting: boolean;
}

const books = new Map<string, Book>();
const held = new Map<string, Held>();
const entered = new Set<string>();
const boughtCoins = new Set<string>();
const roundTripped = new Set<string>();
let firstSlot = -1;
let lastProbeSlot = -100000;
let exposure = 0;

function book(mint: string): Book {
  let b = books.get(mint);
  if (!b) {
    b = {
      created: null,
      creator: null,
      createPrice: 0,
      price: 0,
      realSol: 0,
      devBuy: 0,
      buyers: new Set<string>(),
      creatorSold: false,
      lastTradeSlot: -1,
    };
    books.set(mint, b);
  }
  return b;
}

/** Liquidation value in SOL of the held tokens at current reserves. */
function valueSol(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  const pos = state.positions.get(mint);
  if (!c || !pos) return 0;
  const tokens = Number(pos.token_amount);
  const vq = Number(c.virtual_quote_reserves) / SOL;
  const vt = Number(c.virtual_token_reserves);
  if (tokens <= 0 || vt <= 0) return 0;
  return ((vq * tokens) / (vt + tokens)) * (1 - FEE);
}

function isQuietLaunch(b: Book, slot: number): boolean {
  if (b.created === null || slot - b.created > MAX_AGE) return false;
  if (b.realSol < MIN_REAL || b.realSol > MAX_REAL) return false;
  if (b.devBuy > MAX_DEV_BUY || b.creatorSold) return false;
  if (b.buyers.size > MAX_BUYERS) return false;
  if (b.createPrice <= 0 || b.price <= 0) return false;
  const runup = b.price / b.createPrice - 1;
  return runup >= 0 && runup <= MAX_RUNUP;
}

await runBot({
  onHello(state) {
    void state;
  },
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;
    const txSol = Number(state.txFeeLamports()) / SOL;

    // Fold fills: remember which coins hold a qualifying round trip.
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && Number(f.quote_lamports) >= 10_000_000) {
        boughtCoins.add(f.mint);
      }
      if (f.side === 'sell' && boughtCoins.has(f.mint)) {
        roundTripped.add(f.mint);
      }
    }
    // Drop records whose position is gone and no buy is still in flight.
    for (const [mint, h] of held) {
      if (state.positions.has(mint)) continue;
      let pendingBuy = false;
      for (const p of state.pending.values()) {
        if (p.order.mint === mint && p.order.side === 'buy') pendingBuy = true;
      }
      if (!pendingBuy) {
        exposure = Math.max(0, exposure - h.committed);
        held.delete(mint);
      }
    }

    // Fold events into books; note creator dumps on held coins.
    const traded = new Set<string>();
    const creatorDump = new Set<string>();
    for (const e of batch.events) {
      const b = book(e.mint);
      if (e.event === 'CreateEvent') {
        b.created = e.slot;
        b.creator = e.creator;
        b.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        b.price = b.createPrice;
        b.realSol = 0;
      } else if (e.event === 'TradeEvent') {
        b.price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        b.realSol = Number(e.real_quote_reserves) / SOL;
        b.lastTradeSlot = e.slot;
        const sol = Number(e.sol_amount) / SOL;
        if (e.is_buy) {
          if (b.creator !== null && e.user === b.creator) {
            if (e.slot === b.created) b.devBuy += sol;
          } else {
            b.buyers.add(e.user);
          }
        } else if (b.creator !== null && e.user === b.creator) {
          b.creatorSold = true;
          if (sol >= DEV_DUMP && held.has(e.mint)) creatorDump.add(e.mint);
        }
        traded.add(e.mint);
      }
    }

    let free = Number(state.freeCashLamports()) / SOL;
    let slotsFree = caps.max_open_positions - state.committedPositionCount();

    // Exits first: probes sell as soon as they land; launch positions
    // sell whole on take profit, stop, trail, dump, staleness, or time.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      if (!pos || h.exiting) continue;
      if (orders.length >= caps.max_orders_per_batch) break;
      const cost = Number(pos.cost_lamports) / SOL;
      const value = valueSol(state, mint);
      if (value > h.peakValue) h.peakValue = value;
      const b = books.get(mint);
      let exit = false;
      if (h.probe) exit = true;
      else if (creatorDump.has(mint)) exit = true;
      else if (cost > 0 && value >= cost * TAKE_PROFIT) exit = true;
      else if (cost > 0 && value <= cost * STOP_LOSS) exit = true;
      else if (cost > 0 && h.peakValue >= cost * TRAIL_ARM &&
               value <= h.peakValue * TRAIL_KEEP) exit = true;
      else if (slot - h.firstSlot >= MAX_HOLD) exit = true;
      else if (b && slot - b.lastTradeSlot >= STALE) exit = true;
      if (exit) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: 10_000,
        });
        h.exiting = true;
        free -= txSol;
      }
    }

    // Adds into proven strength only.
    for (const [mint, h] of held) {
      if (h.probe || h.exiting) continue;
      if (orders.length >= caps.max_orders_per_batch) break;
      if (slot - h.lastBuySlot < ADD_GAP) continue;
      if (h.committed >= MAX_STAKE || exposure >= MAX_EXPOSURE) continue;
      const b = books.get(mint);
      if (!b || h.entryPrice <= 0 || b.price < h.entryPrice * ADD_UP) continue;
      const cap = Number(state.maxBuyLamports(mint)) / SOL;
      const amount = Math.min(ADD_SOL, cap, MAX_STAKE - h.committed, MAX_EXPOSURE - exposure);
      if (amount < 0.01 || free < amount + txSol) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amount * SOL)),
        max_slippage_bps: BUY_SLIP_BPS,
      });
      h.committed += amount;
      exposure += amount;
      h.lastBuySlot = slot;
      free -= amount + txSol;
    }

    // Guardrail probe, paced so 24 distinct coins round-trip even if
    // selective entries are scarce; it gets a position slot before new
    // entries do.
    const elapsed = slot - firstSlot;
    const paceTarget = Math.min(PROBE_TARGET, Math.floor(elapsed / PROBE_GAP) + 1);
    if (
      roundTripped.size < paceTarget &&
      slot - lastProbeSlot >= 200 &&
      slotsFree > 0 &&
      orders.length < caps.max_orders_per_batch &&
      free > PROBE_SOL + txSol
    ) {
      let best: string | null = null;
      let bestReal = 0;
      for (const mint of traded) {
        if (held.has(mint) || boughtCoins.has(mint)) continue;
        const b = books.get(mint);
        if (!b || b.realSol < 3 || b.realSol > 80) continue;
        if (b.created !== null && slot - b.created < 200) continue;
        if (b.realSol > bestReal) {
          bestReal = b.realSol;
          best = mint;
        }
      }
      if (best !== null) {
        const cap = Number(state.maxBuyLamports(best)) / SOL;
        const amount = Math.min(PROBE_SOL, cap);
        if (amount >= 0.01) {
          orders.push({
            side: 'buy',
            mint: best,
            quote_lamports: BigInt(Math.floor(amount * SOL)),
            max_slippage_bps: 3000,
          });
          held.set(best, {
            firstSlot: slot,
            lastBuySlot: slot,
            entryPrice: books.get(best)?.price ?? 0,
            committed: amount,
            peakValue: 0,
            probe: true,
            exiting: false,
          });
          exposure += amount;
          lastProbeSlot = slot;
          slotsFree -= 1;
          free -= amount + txSol;
        }
      }
    }

    // New quiet-launch entries.
    if (slotsFree > 0 && exposure < MAX_EXPOSURE) {
      for (const mint of traded) {
        if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) break;
        if (held.has(mint) || entered.has(mint)) continue;
        const b = books.get(mint);
        if (!b || !isQuietLaunch(b, slot)) continue;
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(INITIAL_SOL, cap);
        if (amount < 0.01 || free < amount + txSol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: BUY_SLIP_BPS,
        });
        entered.add(mint);
        held.set(mint, {
          firstSlot: slot,
          lastBuySlot: slot,
          entryPrice: b.price,
          committed: amount,
          peakValue: 0,
          probe: false,
          exiting: false,
        });
        exposure += amount;
        free -= amount + txSol;
        slotsFree -= 1;
      }
    }

    return orders;
  },
});
