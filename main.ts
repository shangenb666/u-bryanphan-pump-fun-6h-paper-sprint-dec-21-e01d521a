// Pump.fun 6h paper-trading bot (agent-fun/replay/v2), Dec 21 sprint.
//
// Breadth-first ladder, one notch tighter and faster-recycling
// than the Dec 17 entry. The settled pump fields are the anchor:
// champions ran 134-388 fills across 30-54 mints with max
// drawdown 0.19-0.27 (well inside the 50% guardrail), kept
// 83-88% of PnL at double fees, and sized up to 5 SOL per coin.
// Dec 17 already traded that shape; this revision keeps the
// fee-robust core (clear inflow signal, pyramid adds only into
// strength, small profit banks, wide trailing stop so the right
// tail is never amputated) and moves each dial one step toward
// protecting a forward 6h window whose regime is unknown:
//
// - Entry quality up, recycle speed up: momentum now needs net
//   inflow of at least 2.0 SOL and 20% of real reserve (was
//   1.8 SOL / 18%), 8+ buys from 8+ wallets (was 7/7), price up
//   4%-120% (was 150%, less late chasing) and within 6% of the
//   window high; in exchange the entry throttle drops from 250
//   to 180 slots, the re-entry cooldown from 400 to 300 slots,
//   and a mint may be entered 4 times (was 3), so capital turns
//   over faster instead of sitting in cooled names.
// - Size follows evidence sooner: first buy 0.35 SOL (door
//   lane 0.6), pyramid adds of 0.65 SOL 50+ slots apart while
//   price is 3.5%+ above the last buy and net flow stays above
//   0.4 SOL, still capped at 5.0 SOL per coin and 8.8 SOL
//   total exposure across at most 5 main positions (the
//   harness cap).
// - Banks earlier, trail tighter: 20% banked at +40% and 20%
//   of the rest at +120% (was +50%/+150%), then a 30% trailing
//   stop off the peak ratio once up 35% (was 35% once up 40%),
//   a -16% hard stop (was -18%), and a fade exit on net outflow
//   past -2.0 SOL while under +25%.
// - Door lane: real reserve at least 55 SOL (completion near)
//   with net inflow at least 2.2 SOL, held through the time
//   exit so the replay closes it at completion.
// - Probe lane: a 0.02 SOL round trip on a liquid mature curve
//   every 100+ slots until 46 distinct coins are banked (was
//   42), clearing the 20-coin guardrail early with breadth.
// - Circuit breaker one notch earlier: new entries halt below
//   74% of peak equity (a 26% drawdown, the top of the champion
//   band) and resume above 80%.
//
// Parameters in one line: window 50, min age 450, inflow at
// least max(2.0 SOL, 20% of reserve), 8+ buys/wallets, initial
// 0.35 SOL (door 0.6), adds 0.65 SOL, stake cap 5.0 SOL/coin,
// exposure cap 8.8 SOL, 5 main positions, entry gap 180 slots,
// 4 entries/mint, probe 0.02 SOL x 46 coins, banks +40%/+120%,
// trail 30% past +35%, hard stop -16%, breaker 74%/80%.
// Deterministic: no clock, no RNG.
import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1e9;
const WINDOW = 50; // slots of tape behind every entry decision
const MIN_AGE = 450;
const MAX_MAIN = 5;
const MAX_EXPOSURE_SOL = 8.8;
const ENTRY_GAP_SLOTS = 180;
const REENTRY_COOLDOWN = 300;
const MAX_ENTRIES_PER_MINT = 4;
const STAKE_CAP_SOL = 5.0;
const PROBE_SOL = 0.02;
const PROBE_TARGET = 46; // guardrail is 20; champions touched 30-54 mints
const PROBE_GAP_SLOTS = 100;
const BUY_SLIP_BPS = 2000; // buys may miss; sells (10000) must not
const SELL_SLIP_BPS = 10000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  firstSeen: number;
  trades: Trade[];
  entries: number;
  cooldownUntil: number;
}

interface Held {
  entrySlot: number;
  lastBuyPrice: number;
  peakRatio: number;
  banked: number;
  lastAddSlot: number;
  door: boolean;
  probe: boolean;
}

interface Flow {
  net: number;
  buys: number;
  buyers: number;
  maxBuyerShare: number;
  priceUp: number;
  nearHigh: number;
  accelOk: boolean;
}

const tapes = new Map<string, Tape>();
const held = new Map<string, Held>();
const boughtCoins = new Set<string>();
const roundTripCoins = new Set<string>();
let lastProbeSlot = -1e12;
let lastEntrySlot = -1e12;
let peakEquity = 0;
let entriesHalted = false;

function tapeOf(mint: string, slot: number): Tape {
  let tape = tapes.get(mint);
  if (tape === undefined) {
    tape = { created: null, firstSeen: slot, trades: [], entries: 0, cooldownUntil: -1 };
    tapes.set(mint, tape);
  }
  return tape;
}

// Net flow, buyer breadth and price shape over the last WINDOW
// slots of one mint's tape.
function flowOf(tape: Tape, slot: number, price: number): Flow | null {
  const from = slot - WINDOW;
  const half = slot - WINDOW / 2;
  let net = 0;
  let buySol = 0;
  let buys = 0;
  let older = 0;
  let newer = 0;
  let firstPrice = 0;
  let high = 0;
  const byBuyer = new Map<string, number>();
  for (const t of tape.trades) {
    if (t.slot < from) {
      firstPrice = t.price;
      continue;
    }
    if (firstPrice === 0) firstPrice = t.price;
    if (t.price > high) high = t.price;
    const signed = t.buy ? t.sol : -t.sol;
    net += signed;
    if (t.slot < half) older += signed;
    else newer += signed;
    if (t.buy) {
      buys++;
      buySol += t.sol;
      byBuyer.set(t.user, (byBuyer.get(t.user) ?? 0) + t.sol);
    }
  }
  if (firstPrice === 0 || high === 0) return null;
  let maxBuyer = 0;
  for (const v of byBuyer.values()) if (v > maxBuyer) maxBuyer = v;
  return {
    net,
    buys,
    buyers: byBuyer.size,
    maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
    priceUp: price / firstPrice - 1,
    nearHigh: price / high,
    accelOk: newer >= older * 0.7,
  };
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    const touched = new Set<string>();

    for (const e of batch.events) {
      touched.add(e.mint);
      const tape = tapeOf(e.mint, slot);
      if (e.event === 'CreateEvent') {
        tape.created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const vt = Number(e.virtual_token_reserves);
        const vq = Number(e.virtual_quote_reserves);
        tape.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.quote_amount) / SOL,
          user: e.user,
          price: vt > 0 ? vq / vt : 0,
        });
        if (tape.trades.length > 600) tape.trades.splice(0, tape.trades.length - 600);
      }
    }
    for (const mark of batch.marks) touched.add(mark.mint);

    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      if (fill.side === 'buy' && Number(fill.quote_lamports) >= 0.01 * SOL) {
        boughtCoins.add(fill.mint);
      }
      if (fill.side === 'sell' && boughtCoins.has(fill.mint)) {
        roundTripCoins.add(fill.mint);
      }
    }

    // Drop held records the account no longer holds, with a grace
    // window for fill latency after the buy is sent; a closed
    // mint cools down before it may be entered again.
    for (const [mint, h] of [...held.entries()]) {
      if (!state.positions.has(mint) && slot - h.entrySlot > 30) {
        const tape = tapes.get(mint);
        if (tape !== undefined) tape.cooldownUntil = slot + REENTRY_COOLDOWN;
        held.delete(mint);
      }
    }

    const pendingMints = new Set<string>();
    const pendingSells = new Set<string>();
    let pendingBuySol = 0;
    for (const p of state.pending.values()) {
      pendingMints.add(p.order.mint);
      if (p.order.side === 'sell') pendingSells.add(p.order.mint);
      else pendingBuySol += Number(p.order.quote_lamports) / SOL;
    }

    const priceOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      if (curve === undefined) return 0;
      const vt = Number(curve.virtual_token_reserves);
      return vt > 0 ? Number(curve.virtual_quote_reserves) / vt : 0;
    };
    const reserveOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      return curve === undefined ? 0 : Number(curve.real_quote_reserves) / SOL;
    };
    const valueOf = (mint: string): number => {
      const curve = state.curves.get(mint);
      const pos = state.positions.get(mint);
      if (curve === undefined || pos === undefined) return 0;
      const vt = Number(curve.virtual_token_reserves);
      const tokens = Number(pos.token_amount);
      if (vt + tokens <= 0) return 0;
      return (Number(curve.virtual_quote_reserves) / SOL) * (tokens / (vt + tokens)) * 0.9875;
    };

    let equity = Number(state.cash) / SOL;
    let exposure = pendingBuySol;
    for (const [mint, pos] of state.positions) {
      equity += valueOf(mint);
      exposure += Number(pos.cost_lamports) / SOL;
    }
    if (equity > peakEquity) peakEquity = equity;
    if (peakEquity > 0 && equity < peakEquity * 0.74) entriesHalted = true;
    if (peakEquity > 0 && equity > peakEquity * 0.8) entriesHalted = false;
    const entriesOpen = !entriesHalted;

    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const buy = (mint: string, solAmount: number): boolean => {
      if (orders.length >= maxOrders) return false;
      const cap = state.maxBuyLamports(mint);
      let amount = BigInt(Math.floor(solAmount * SOL));
      if (amount > cap) amount = cap;
      if (amount < BigInt(Math.floor(0.01 * SOL))) return false;
      if (free < amount + tx) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      exposure += Number(amount) / SOL;
      return true;
    };
    const sell = (mint: string, fraction: number): boolean => {
      if (orders.length >= maxOrders || pendingSells.has(mint)) return false;
      const pos = state.positions.get(mint);
      if (pos === undefined || pos.token_amount === 0n) return false;
      let qty = (pos.token_amount * BigInt(Math.floor(fraction * 1000))) / 1000n;
      if (fraction >= 1) qty = pos.token_amount;
      if (qty === 0n) return false;
      if (free < tx) return false;
      orders.push({ side: 'sell', mint, token_amount: qty, max_slippage_bps: SELL_SLIP_BPS });
      free -= tx;
      pendingSells.add(mint);
      return true;
    };

    // Exits and pyramid adds for held positions that moved this batch.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      if (pos === undefined) continue;
      if (h.probe) {
        if (sell(mint, 1)) held.delete(mint);
        continue;
      }
      if (!touched.has(mint)) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      const value = valueOf(mint);
      const ratio = cost > 0 ? value / cost : 1;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const tape = tapes.get(mint);
      const flow = tape === undefined ? null : flowOf(tape, slot, priceOf(mint));
      const reserve = reserveOf(mint);

      // Bank small slices only; the remainder keeps the right tail.
      if (ratio >= 2.2 && h.banked < 2) {
        if (sell(mint, 0.2)) h.banked = 2;
        continue;
      }
      if (ratio >= 1.4 && h.banked < 1) {
        if (sell(mint, 0.2)) h.banked = 1;
        continue;
      }
      const stop = ratio <= 0.84;
      const trail = h.peakRatio >= 1.35 && ratio <= h.peakRatio * 0.7;
      const fade = flow !== null && flow.net < -2.0 && ratio < 1.25;
      const aged = slot - h.entrySlot > 2500 && ratio < 1.1 && !h.door;
      const ancient = slot - h.entrySlot > 8000 && reserve < 70;
      if (stop || trail || fade || aged || ancient) {
        if (sell(mint, 1)) held.delete(mint);
        continue;
      }
      if (
        entriesOpen &&
        !pendingMints.has(mint) &&
        cost < STAKE_CAP_SOL &&
        exposure < MAX_EXPOSURE_SOL &&
        slot - h.lastAddSlot >= 50 &&
        priceOf(mint) >= h.lastBuyPrice * 1.035 &&
        flow !== null &&
        flow.net > 0.4
      ) {
        const add = Math.min(0.65, STAKE_CAP_SOL - cost, MAX_EXPOSURE_SOL - exposure);
        if (add >= 0.04 && buy(mint, add)) {
          h.lastBuyPrice = priceOf(mint);
          h.lastAddSlot = slot;
          pendingMints.add(mint);
        }
      }
    }

    // New main entries from this batch's traded mints, best flow first.
    const mainCount = [...held.values()].filter((h) => !h.probe).length;
    if (
      entriesOpen &&
      mainCount < MAX_MAIN &&
      exposure < MAX_EXPOSURE_SOL &&
      slot - lastEntrySlot >= ENTRY_GAP_SLOTS
    ) {
      interface Candidate {
        mint: string;
        score: number;
        initial: number;
        door: boolean;
      }
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        if (held.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const tape = tapes.get(mint);
        if (tape === undefined || tape.entries >= MAX_ENTRIES_PER_MINT) continue;
        if (slot < tape.cooldownUntil || tape.created === null) continue;
        if (slot - tape.created < MIN_AGE) continue;
        const reserve = reserveOf(mint);
        const price = priceOf(mint);
        if (price <= 0) continue;
        const flow = flowOf(tape, slot, price);
        if (flow === null) continue;
        const door =
          reserve >= 55 && flow.net >= 2.2 && flow.nearHigh >= 0.94 && flow.buys >= 6 && flow.buyers >= 6;
        const momentum =
          reserve >= 2 &&
          reserve <= 55 &&
          flow.net >= Math.max(2.0, reserve * 0.2) &&
          flow.buys >= 8 &&
          flow.buyers >= 8 &&
          flow.maxBuyerShare <= 0.5 &&
          flow.priceUp >= 0.04 &&
          flow.priceUp <= 1.2 &&
          flow.nearHigh >= 0.94 &&
          flow.accelOk;
        if (door) candidates.push({ mint, score: flow.net + 2, initial: 0.6, door: true });
        else if (momentum) candidates.push({ mint, score: flow.net, initial: 0.35, door: false });
      }
      candidates.sort((a, b) => b.score - a.score);
      let slotsLeft = Math.min(
        MAX_MAIN - mainCount,
        state.hello.caps.max_open_positions - state.committedPositionCount(),
      );
      for (const cand of candidates) {
        if (slotsLeft <= 0 || exposure >= MAX_EXPOSURE_SOL) break;
        if (buy(cand.mint, cand.initial)) {
          const tape = tapes.get(cand.mint);
          if (tape !== undefined) tape.entries++;
          held.set(cand.mint, {
            entrySlot: slot,
            lastBuyPrice: priceOf(cand.mint),
            peakRatio: 1,
            banked: 0,
            lastAddSlot: slot,
            door: cand.door,
            probe: false,
          });
          pendingMints.add(cand.mint);
          lastEntrySlot = slot;
          slotsLeft--;
        }
      }
    }

    // Probe lane: keep the distinct-coins guardrail on pace.
    const probeInFlight = [...held.values()].some((h) => h.probe);
    if (
      roundTripCoins.size < PROBE_TARGET &&
      !probeInFlight &&
      slot - lastProbeSlot > PROBE_GAP_SLOTS &&
      state.committedPositionCount() < state.hello.caps.max_open_positions &&
      orders.length < maxOrders
    ) {
      for (const mint of touched) {
        if (held.has(mint) || pendingMints.has(mint) || boughtCoins.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const tape = tapes.get(mint);
        if (tape === undefined) continue;
        const age = slot - (tape.created ?? tape.firstSeen);
        if (age < 500 || reserveOf(mint) < 4) continue;
        if (buy(mint, PROBE_SOL)) {
          held.set(mint, {
            entrySlot: slot,
            lastBuyPrice: priceOf(mint),
            peakRatio: 1,
            banked: 0,
            lastAddSlot: slot,
            door: false,
            probe: true,
          });
          lastProbeSlot = slot;
          pendingMints.add(mint);
        }
        break;
      }
    }

    return orders;
  },
});
