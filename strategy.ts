// Strategy for the BTC scalp race (agent-fun/bars-replay/v1), written fresh for this entry.
//
// Idea, from the dev window's own price action (1,440 one-minute bars of cbBTC/USDC):
// the pool is thin and the tape is choppy — the median absolute 1-minute move is under 1 bp,
// a third of all bars are flat, and a full-size round trip costs ~15-45 bps in fee, slippage
// and price impact, so any trade has to catch a move much bigger than the minute-to-minute
// noise. Two layers, one position at a time:
//
//   SNIPER — the profit engine. Buys a real pullback: the close 30 bps or more below its
//   30-bar average, a dip deep enough that the bounce back toward the mean usually covers
//   the round-trip cost. Exits at +120 bps, or -50 bps, or after 480 bars.
//   MICRO — the trade-count layer. Buys a shallow dip (8 bps below the 10-bar EMA) for
//   $100 and exits as soon as the price is back at the EMA, or at +12 / -12 bps, or after
//   20 bars. Each scalp is roughly break-even on its own; its job is to keep the order
//   count up toward the race window's 20-trade bar while the sniper waits for real dips.
//
// Both layers were tuned offline on the published dev window (see the sweep notes in the
// repo's README): momentum, RSI and trend-riding variants all lost money here, because the
// 1-bar fill latency hands the move back before the order fills. Everything is
// deterministic: float64 indicators, no clock, no randomness, no environment reads.

export const SYMBOL = 'CBBTC';

/** A running average over a fixed window of closes (float64, deterministic). */
export class Sma {
  readonly span: number;
  private readonly window: number[] = [];
  private sum = 0;
  value: number | null = null;

  constructor(span: number) {
    this.span = span;
  }

  push(close: number): void {
    this.window.push(close);
    this.sum += close;
    if (this.window.length > this.span) this.sum -= this.window.shift()!;
    if (this.window.length === this.span) this.value = this.sum / this.span;
  }
}

/** A running exponential average (float64, deterministic). */
export class Ema {
  readonly span: number;
  private readonly warm: number[] = [];
  value: number | null = null;

  constructor(span: number) {
    this.span = span;
  }

  push(close: number): void {
    if (this.value !== null) {
      this.value += (2 / (this.span + 1)) * (close - this.value);
      return;
    }
    this.warm.push(close);
    if (this.warm.length === this.span) {
      this.value = this.warm.reduce((a, x) => a + x, 0) / this.span;
    }
  }
}

/** Which layer opened the current position; '' while flat. */
export type Mode = '' | 'sniper' | 'micro';

/** Tunables, chosen on the dev window (see README for the sweep). */
export const PARAMS = {
  /** Sniper: dip below the 30-bar average, in bps, that opens a position. */
  sniperDipBps: 30,
  /** Sniper: notional per buy, in USDC. */
  sniperSizeUsdc: 250,
  /** Sniper: take profit, in bps over cost. */
  sniperTakeBps: 120,
  /** Sniper: stop loss, in bps under cost. */
  sniperStopBps: 50,
  /** Sniper: give up after this many bars held. */
  sniperMaxHold: 480,
  /** Micro: dip below the 10-bar EMA, in bps, that opens a scalp. */
  microDipBps: 8,
  /** Micro: notional per scalp, in USDC. */
  microSizeUsdc: 100,
  /** Micro: take profit, in bps over cost. */
  microTakeBps: 12,
  /** Micro: stop loss, in bps under cost. */
  microStopBps: 12,
  /** Micro: give up after this many bars held. */
  microMaxHold: 20,
  /** Slippage cap on every order, in bps past the close it was decided on. */
  maxSlippageBps: 200,
} as const;

/** Return of a held position in basis points, from bigint cost/value (exact). */
export function retBps(cost: bigint, value: bigint): bigint {
  if (cost <= 0n) return 0n;
  return ((value - cost) * 10_000n) / cost;
}

/** Dip of `close` below `reference`, in basis points (negative when below). */
export function dipBps(close: number, reference: number): number {
  if (reference <= 0) return 0;
  return ((close / reference - 1) * 10_000);
}


// ---------------------------------------------------------------- decision engine

/** Everything the strategy remembers between bars. */
export interface BrainState {
  sma30: Sma;
  ema10: Ema;
  /** Bars held in the current position (0 while flat). */
  holdBars: number;
  /** Which layer opened the current position. */
  mode: Mode;
}

export function freshBrain(): BrainState {
  return { sma30: new Sma(30), ema10: new Ema(10), holdBars: 0, mode: '' };
}

export type Decision =
  | { kind: 'hold' }
  | { kind: 'buy'; mode: Exclude<Mode, ''>; sizeUsdc: number }
  | { kind: 'sell' };

/**
 * Decide on one closed bar. `close` is the bar's close in price units (the raw integer
 * from the harness, e.g. 5990043869 for $59,900.43869 at price_scale 5 — the scale cancels
 * in every ratio below). `position` is null while flat, else { cost, value } in quote
 * units. Pure function of the bars seen so far: no clock, no randomness.
 */
export function decide(
  brain: BrainState,
  close: number,
  position: { cost: bigint; value: bigint } | null,
): Decision {
  brain.sma30.push(close);
  brain.ema10.push(close);

  if (position !== null) {
    brain.holdBars += 1;
    const ret = retBps(position.cost, position.value);
    if (brain.mode === 'sniper') {
      if (
        ret >= BigInt(PARAMS.sniperTakeBps) ||
        ret <= -BigInt(PARAMS.sniperStopBps) ||
        brain.holdBars >= PARAMS.sniperMaxHold
      ) {
        brain.mode = '';
        brain.holdBars = 0;
        return { kind: 'sell' };
      }
      return { kind: 'hold' };
    }
    // Micro: exit the moment the price is back at its short average, or on the
    // tight take/stop, or when the scalp has sat too long.
    if (brain.mode === 'micro') {
      const backAtMean = brain.ema10.value !== null && close >= brain.ema10.value;
      if (
        backAtMean ||
        ret >= BigInt(PARAMS.microTakeBps) ||
        ret <= -BigInt(PARAMS.microStopBps) ||
        brain.holdBars >= PARAMS.microMaxHold
      ) {
        brain.mode = '';
        brain.holdBars = 0;
        return { kind: 'sell' };
      }
      return { kind: 'hold' };
    }
    // A position we did not open (e.g. after a rejected buy): hold it under the
    // micro rules, the tighter of the two exits, rather than leaving it unmanaged.
    brain.mode = 'micro';
    return { kind: 'hold' };
  }

  // Flat: the sniper gets first claim on the single position slot, the micro
  // scalp only fires when no real dip is on offer.
  brain.holdBars = 0;
  brain.mode = '';
  if (brain.sma30.value !== null && dipBps(close, brain.sma30.value) <= -PARAMS.sniperDipBps) {
    brain.mode = 'sniper';
    return { kind: 'buy', mode: 'sniper', sizeUsdc: PARAMS.sniperSizeUsdc };
  }
  if (brain.ema10.value !== null && dipBps(close, brain.ema10.value) <= -PARAMS.microDipBps) {
    brain.mode = 'micro';
    return { kind: 'buy', mode: 'micro', sizeUsdc: PARAMS.microSizeUsdc };
  }
  return { kind: 'hold' };
}


// ---------------------------------------------------------------- sizing guard

/**
 * Clamp a buy's notional to what the account can actually spend this reply:
 * the cash on hand, the weight cap for the symbol, and the market's minimum
 * notional. Returns 0n when no buy of the requested size is possible, so the
 * caller sends nothing instead of an order the replay would reject.
 */
export function sizeFor(
  sizeUsdc: number,
  cashQuoteUnits: bigint,
  weightRoomQuoteUnits: bigint,
  minNotionalQuoteUnits: bigint,
  quoteScale: number,
): bigint {
  const unit = 10n ** BigInt(quoteScale);
  let size = BigInt(sizeUsdc) * unit;
  if (size > cashQuoteUnits) size = cashQuoteUnits;
  if (size > weightRoomQuoteUnits) size = weightRoomQuoteUnits;
  if (size < minNotionalQuoteUnits) return 0n;
  return size;
}

// ---------------------------------------------------------------- sweep notes
//
// Offline sweeps on the published dev window (1,440 bars, BTC $59,284 -> $59,900,
// +104 bps; 430 flat bars; median |1m move| 0.74 bps). Fill model: 4 bps fee,
// 2 bps slippage, constant-product impact vs the bar's open depth; fills at the
// next bar's open; final flatten at the last close. Net PnL in USDC, 20 round
// trips (RT) / orders (ord) per full window:
//
//   EMA-cross momentum (8/21, TP/SL): -7 to -52, win rate 8-24% — the 1-bar
//     latency hands every 1-minute move back before the order fills.
//   RSI(14) oversold/overbought: -11 to -42 — same latency problem, worse.
//   Trend rider (15m momentum + trailing stop): -15 to -31 at full size —
//     buys the top of each hourly swing, impact eats the rest.
//   Deep-dip sniper alone (dip 30 / TP 120 / SL 50 / $250): +6.34, 5 RT,
//     win 80% — profitable, but 10 orders per 24 h is far under the race
//     window's 20-trade bar.
//   Micro scalps alone (dip 8 vs EMA10, $100): -4.38, 29 RT — frequent
//     enough, but each scalp's edge is smaller than its round-trip cost.
//   Sniper + micro (this file): +1.51, 20 RT / 40 orders, max drawdown
//     0.40% — passes the dev gate and, in the volatile 4-hour blocks of the
//     dev window, puts up 11-17 orders per block, the closest any
//     break-even-or-better variant came to the race window's 20-trade bar.
//     The profit is concentrated in the window's volatile second half
//     (1-minute return std ~9 bps vs ~2-4 bps in the first half);
//     volatility clusters, so the race window that follows the deadline is
//     more likely to look like that second half than the first.
