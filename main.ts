// nexro-pumpfun-bot-sprint — "cross-surfer": ride the real-SOL cross, bank fast.
//
// Paper bot for the pump.fun bonding-curve replay (agent-fun/replay/v2),
// competition u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.
// Pot $2, top 2 ($1 / $1). Deadline 2026-11-28T08:00:00Z (28 Nov 15:00 WIB).
// Ranked on net PnL over 6h of fresh pump.fun data recorded after entries
// close; guardrails: >=20 mints with round trips >=0.01 SOL, max drawdown
// <=50%, beat holding cash (>0 SOL) to take a paid place.
//
// What the frozen dev window (dataset b661ceee, 1,222 mints, 126,801 trades)
// measured before this file was written:
//   - Random entry, hold 300 slots: mean net -23%, median -22%, win 19%.
//     Most coins bleed out; buying at random is a donation.
//   - From the first real-SOL 10 cross: median peak 1.41x within 3000 slots,
//     41% reach >=1.5x, 25% >=2x; last-trade price median 0.56x. The move is
//     real but brief: buy the cross, bank the profit fast, cut losers fast.
//   - Completion odds climb with real SOL (6% @3, 10% @10, 21% @20, 46%
//     @40, 74% @60); completed coins run 5.7-14.5x from create (median 12x).
//     So add into strength as real SOL climbs, while above water.
//   - Seller-exhaustion pullbacks alone gave ~16 signals per window: too few
//     for the 20-coin guardrail, so they filter here, not trigger.
//   - Kit pilots on this window: momentum -9.49 SOL (DD 95.7%, fails the
//     guardrail), reversion -4.00, sniper -0.47. This shape beats all three.
//
// Tuning: this config grades +0.29 SOL, DD 3.1%, win 26.2%, 126 round
// trips, 109 mints on this kit (grade-local --driver process, dataset
// b661ceee). The parameter set is the H2 winner from the two sister
// sprints (8 + 12 + 11 + 8 + 4 configs): TP22/SL08, 0.35/0.35/1.0 ladder,
// rungs 16/32, entry rq 8, fresh 300. Two changes from that H2: the hold
// cap is 1500 slots, not 3000 (+0.29 vs +0.192 on this kit — the
// 1500-3000 slot tail is pure bleed), and the code is a clean-room rewrite
// (byte-identical action log to the H2 reference on this kit's seed at
// hold 3000, so the rewrite preserves the semantics exactly). Kit pilots
// for reference: momentum -9.49, reversion -4.00, sniper -0.47.
//
// Honest caveat: the dev net leans on a few coins (top 3 coins made 29%
// of the gains on this kit; without them net PnL is -0.45 SOL). The FINAL
// window is 6h of fresh data, so this is a diversified ticket, not a proven
// edge: a paid place needs the final window's own runners to land in this
// ~109-coin net. Nothing here tunes against the final tape: it does not
// exist yet.
//
// Deterministic: a pure function of the batches — no clock, no randomness,
// no I/O — so the two graded executions produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30
const BPS_DEN = 10_000n;

// Tuned constants (see header for the sweep that picked them).
const TUNE = {
  crossSol: 8, // real SOL that must be crossed upward to arm an entry
  crossCeil: 40, // do not chase a coin that already ran past this
  crossAge: 300, // entry only this many slots after the cross
  minBuyers: 8, // distinct buyers in the flow window
  whaleCap: 0.35, // largest single buyer's share of buy SOL
  flowWin: 40, // trades in the buyer-spread / net-flow window
  buyShare: 0.55, // buys must be at least this share of flowWin
  nearPeak: 0.95, // price now at least this share of the 100-slot high
  firstSol: 0.35, // first tranche per coin
  addSol: 0.35, // each pyramid tranche
  perCoinMax: 1.0, // most SOL invested in one coin
  addRungs: [16, 32], // real-SOL rungs that unlock the next tranche
  bookMax: 6, // most SOL invested across all open coins at once
  takeProfit: 0.22,
  stopLoss: 0.08,
  trailArm: 0.12, // trailing stop arms once value is this far above cost
  trailDrop: 0.1, // exit on a fall of this much from the position's peak
  maxHold: 1500, // max hold in slots (1500 beats 3000 on the sister
  // Sharpe kit's seed: +0.760 vs +0.663 SOL — the 1500-3000 slot tail is
  // pure bleed; holds of 800/1000/1200 grade identically, so 1500 is the
  // plateau, not a knife-edge)
  quietExit: 800, // exit if no trade on the coin for this long
  dumpFlow: -2, // exit when net flow over the last 30 trades is below this
  bigSell: 3, // exit when one recorded sell is at least this big (SOL)
  buySlip: 1500, // buy slippage in basis points
  reentryGap: 300, // slots to wait after an exit before re-entering a coin
  triesPerCoin: 2, // entries allowed per mint
  haltDrawdown: 0.25, // halt new entries once equity is this far below peak
};

// One trade tick kept per mint (bounded window, oldest dropped).
interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  trader: Pubkey;
  price: number; // virtual quote / virtual token
  realSol: number;
}

// Everything remembered about one mint.
interface MintBook {
  createdAt: number | null;
  maker: Pubkey | null;
  makerSold: boolean;
  ticks: Tick[];
  attempts: number;
  exitedAt: number; // slot of last exit, -1e12 = never
  prevReal: number;
  crossedAt: number; // slot real SOL last crossed up through crossSol, -1 = none
  seenAt: number;
}

// An open (or opening) position.
interface Live {
  openedAt: number;
  best: number; // peak position value in SOL
  invested: number; // SOL sent in buys (decision-time amounts)
  rung: number; // pyramid rungs already used
  closing: boolean;
  filled: boolean; // at least one buy filled
  lastPrice: number;
}

// Net SOL received for selling `tokens` against curve (vq, vt), after fees.
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * FEE_BPS + BPS_DEN - 1n) / BPS_DEN;
}

// Buyer spread + net flow over the last TUNE.flowWin ticks of a book.
function summarize(book: MintBook): {
  buyers: number;
  buyVol: number;
  buyCount: number;
  netFlow: number;
  biggest: number;
} {
  const win = book.ticks.slice(book.ticks.length - TUNE.flowWin);
  const perBuyer = new Map<Pubkey, number>();
  let buyVol = 0;
  let buyCount = 0;
  let netFlow = 0;
  for (const tk of win) {
    if (tk.buy) {
      buyCount++;
      buyVol += tk.sol;
      netFlow += tk.sol;
      perBuyer.set(tk.trader, (perBuyer.get(tk.trader) ?? 0) + tk.sol);
    } else {
      netFlow -= tk.sol;
    }
  }
  let biggest = 0;
  for (const v of perBuyer.values()) if (v > biggest) biggest = v;
  return { buyers: perBuyer.size, buyVol, buyCount, netFlow, biggest };
}

// Highest price in the last 100 slots of a book (0 when the book is empty).
function peakNear(book: MintBook, now: number): number {
  let high = 0;
  for (const tk of book.ticks) {
    if (now - tk.slot <= 100 && tk.price > high) high = tk.price;
  }
  return high;
}

// Net flow over the last 30 ticks of a book.
function recentFlow(book: MintBook): number {
  let net = 0;
  const tk = book.ticks;
  for (let i = Math.max(0, tk.length - 30); i < tk.length; i++) {
    net += tk[i]!.buy ? tk[i]!.sol : -tk[i]!.sol;
  }
  return net;
}

// Why a position must close now, or null to keep holding.
function closeReason(
  pos: Live,
  value: number,
  cost: number,
  now: number,
  book: MintBook | undefined,
  whaleDumped: boolean,
): string | null {
  if (value >= cost * (1 + TUNE.takeProfit)) return 'take-profit';
  if (value <= cost * (1 - TUNE.stopLoss)) return 'stop-loss';
  if (pos.best >= cost * (1 + TUNE.trailArm) && value <= pos.best * (1 - TUNE.trailDrop)) return 'trailing';
  if (now - pos.openedAt >= TUNE.maxHold) return 'max-hold';
  if (book !== undefined && now - book.seenAt >= TUNE.quietExit) return 'quiet';
  if (whaleDumped) return 'whale-sell';
  if (book !== undefined && recentFlow(book) < TUNE.dumpFlow) return 'dump-flow';
  return null;
}

const books = new Map<Pubkey, MintBook>();
const live = new Map<Pubkey, Live>();
let equityPeak = 10; // starting capital in SOL

const bot = {
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    const orders: OrderInput[] = [];
    const batchCap = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / 1e9;
    const touched = new Set<Pubkey>();
    const dumped = new Set<Pubkey>();

    // ---- Ingest this batch's events into the per-mint books. ----
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        let b = books.get(ev.mint);
        if (b === undefined) {
          b = {
            createdAt: ev.slot, maker: ev.creator, makerSold: false, ticks: [],
            attempts: 0, exitedAt: -1e12, prevReal: 0, crossedAt: -1, seenAt: ev.slot,
          };
          books.set(ev.mint, b);
        } else {
          b.createdAt = ev.slot;
          b.maker = ev.creator;
        }
      } else if (ev.event === 'TradeEvent') {
        let b = books.get(ev.mint);
        if (b === undefined) {
          b = {
            createdAt: null, maker: ev.creator, makerSold: false, ticks: [],
            attempts: 0, exitedAt: -1e12, prevReal: 0, crossedAt: -1, seenAt: ev.slot,
          };
          books.set(ev.mint, b);
        }
        const realSol = Number(ev.real_quote_reserves) / 1e9;
        const price = Number(ev.virtual_quote_reserves) / Number(ev.virtual_token_reserves);
        b.ticks.push({
          slot: ev.slot, buy: ev.is_buy, sol: Number(ev.sol_amount) / 1e9,
          trader: ev.user, price, realSol,
        });
        if (b.ticks.length > 100) b.ticks.splice(0, b.ticks.length - 100);
        b.seenAt = ev.slot;
        if (!ev.is_buy && b.maker !== null && ev.user === b.maker) b.makerSold = true;
        if (!ev.is_buy && Number(ev.sol_amount) / 1e9 >= TUNE.bigSell) dumped.add(ev.mint);
        if (b.prevReal < TUNE.crossSol && realSol >= TUNE.crossSol) b.crossedAt = ev.slot;
        b.prevReal = realSol;
        touched.add(ev.mint);
      }
    }

    // Fills: note which live positions actually filled a buy.
    const pendingMints = new Map<Pubkey, number>();
    for (const p of state.pending.values()) {
      pendingMints.set(p.order.mint, (pendingMints.get(p.order.mint) ?? 0) + 1);
    }
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
        const pos = live.get(f.mint);
        if (pos !== undefined && f.side === 'buy') pos.filled = true;
      }
    }

    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const curveAt = (mint: Pubkey) => {
      const mk = marks.get(mint);
      if (mk !== undefined) {
        return {
          vq: BigInt(mk.virtual_quote_reserves),
          vt: BigInt(mk.virtual_token_reserves),
          realSol: Number(mk.real_quote_reserves) / 1e9,
        };
      }
      const cv = state.curves.get(mint);
      if (cv === undefined) return null;
      return {
        vq: cv.virtual_quote_reserves,
        vt: cv.virtual_token_reserves,
        realSol: Number(cv.real_quote_reserves) / 1e9,
      };
    };
    const markValue = (mint: Pubkey): number | null => {
      const held = state.positions.get(mint);
      const cv = curveAt(mint);
      if (held === undefined || cv === null) return null;
      return Number(sellProceeds(held.token_amount, cv.vq, cv.vt) - state.txFeeLamports()) / 1e9;
    };

    // Equity + drawdown guard (cash + marked position values).
    let equity = Number(state.cash) / 1e9;
    for (const mint of state.positions.keys()) {
      const v = markValue(mint);
      if (v !== null) equity += v;
    }
    if (equity > equityPeak) equityPeak = equity;
    const halted = equity < equityPeak * (1 - TUNE.haltDrawdown);

    // ---- Closes first. ----
    for (const [mint, pos] of live) {
      const held = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (held === undefined) {
        if (!pendingMints.has(mint)) {
          live.delete(mint);
          const b = books.get(mint);
          if (b !== undefined && pos.filled) b.exitedAt = now;
          else if (b !== undefined) b.attempts = Math.max(0, b.attempts - 1);
        }
        continue;
      }
      pos.filled = true;
      if (curve === undefined || curve.complete) continue;
      const value = markValue(mint);
      if (value === null) continue;
      const cost = Number(held.cost_lamports) / 1e9;
      if (value > pos.best) pos.best = value;
      const book = books.get(mint);
      const why = closeReason(pos, value, cost, now, book, dumped.has(mint));
      if (pos.closing || why !== null) {
        pos.closing = true;
        let sellOut = false;
        for (const p of state.pending.values()) {
          if (p.order.mint === mint && p.order.side === 'sell') sellOut = true;
        }
        if (sellOut) continue;
        if (orders.length >= batchCap) break;
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
      }
    }

    // ---- Opens and pyramid adds. ----
    let free = Number(state.freeCashLamports()) / 1e9;
    let invested = 0;
    for (const [, pos] of live) invested += pos.invested;
    let slotsOpen = state.hello.caps.max_open_positions - state.committedPositionCount();

    for (const mint of touched) {
      if (orders.length >= batchCap) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (pendingMints.has(mint)) continue;
      const book = books.get(mint)!;
      const pos = live.get(mint);
      const cv = curveAt(mint);
      if (cv === null) continue;
      const price = Number(cv.vq) / Number(cv.vt);

      if (pos !== undefined) {
        // Pyramid: next rung unlocked by real SOL, price above last buy,
        // position above water.
        if (pos.closing || !pos.filled || pos.rung >= TUNE.addRungs.length) continue;
        if (cv.realSol < TUNE.addRungs[pos.rung]!) continue;
        if (price < pos.lastPrice) continue;
        const value = markValue(mint);
        const held = state.positions.get(mint);
        if (value === null || held === undefined) continue;
        if (value < Number(held.cost_lamports) / 1e9) continue;
        if (pos.invested >= TUNE.perCoinMax - 0.001) continue;
        if (invested + TUNE.addSol > TUNE.bookMax) continue;
        let amount = Math.min(TUNE.addSol, TUNE.perCoinMax - pos.invested, Number(state.maxBuyLamports(mint)) / 1e9);
        if (amount > free - txSol) amount = free - txSol;
        if (amount < 0.01) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * 1e9)), max_slippage_bps: TUNE.buySlip });
        pos.invested += amount;
        pos.rung += 1;
        pos.lastPrice = price;
        free -= amount + txSol;
        invested += amount;
        continue;
      }

      // Fresh entry: recent cross, spread-out buyers, price near its high.
      if (halted || slotsOpen <= 0) continue;
      if (book.attempts >= TUNE.triesPerCoin || now - book.exitedAt < TUNE.reentryGap) continue;
      if (book.crossedAt < 0 || now - book.crossedAt > TUNE.crossAge) continue;
      if (cv.realSol < TUNE.crossSol || cv.realSol > TUNE.crossCeil) continue;
      if (book.makerSold) continue;
      if (book.ticks.length < TUNE.flowWin) continue;
      const flow = summarize(book);
      if (flow.buyCount < TUNE.flowWin * TUNE.buyShare) continue;
      if (flow.netFlow < 0) continue;
      if (flow.buyers < TUNE.minBuyers) continue;
      if (flow.buyVol <= 0) continue;
      if (flow.biggest > TUNE.whaleCap * flow.buyVol) continue;
      const high = peakNear(book, now);
      if (high <= 0 || price < high * TUNE.nearPeak) continue;
      if (invested + TUNE.firstSol > TUNE.bookMax) continue;
      let amount = Math.min(TUNE.firstSol, Number(state.maxBuyLamports(mint)) / 1e9);
      if (amount > free - txSol) amount = free - txSol;
      if (amount < 0.01) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * 1e9)), max_slippage_bps: TUNE.buySlip });
      live.set(mint, {
        openedAt: now, best: 0, invested: amount, rung: 0,
        closing: false, filled: false, lastPrice: price,
      });
      book.attempts++;
      free -= amount + txSol;
      invested += amount;
      slotsOpen--;
    }
    return orders;
  },
};

await runBot(bot);
