// BTC Race 4h — entrypoint. Speaks agent-fun/bars-replay/v1 through the kit shim
// in vendor/ and hands every bar to the strategy in strategy.ts.
//
// The bot is long only, one open position, and answers every batch with exactly
// one reply echoing its seq. All decisions come from the bars themselves: no wall
// clock, no randomness, no environment reads, so two executions on the same data
// produce the same orders.

import { runBars, type BarsState, type Batch, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';
import { decide, freshBrain, PARAMS, sizeFor, SYMBOL, type BrainState } from './strategy.ts';

const brain: BrainState = freshBrain();

await runBars({
  onHello(state: BarsState): void {
    // Fail fast on a universe that does not carry the asset this bot trades:
    // every later decision assumes CBBTC is there.
    if (!state.symbols.has(SYMBOL)) {
      throw new Error(`universe has no ${SYMBOL}`);
    }
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // A minute the recorder took no sample for has no CBBTC bar: nothing to learn
    // from it and nothing to decide on.
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];

    // Indicators read every bar, warm-up included, so they are seeded by the
    // time the first tradable batch arrives.
    const close = Number(bar.c);
    const held = state.positions.get(SYMBOL);
    const position =
      held !== undefined
        ? { cost: held.cost, value: state.value(SYMBOL, held.qty) }
        : null;

    // A fill that was refused leaves no position: forget the layer that tried
    // to open it, so the next bar can decide fresh.
    if (position === null) brain.mode = '';

    const decision = decide(brain, close, position);
    if (decision.kind === 'hold') return [];

    if (decision.kind === 'sell') {
      if (held === undefined) return [];
      const order: SellInput = {
        side: 'sell',
        symbol: SYMBOL,
        qty: held.qty,
        max_slippage_bps: PARAMS.maxSlippageBps,
      };
      return [order];
    }

    // Buy: clamp to cash, weight room and the market's minimum notional.
    if (state.warmingUp) return [];
    const size = sizeFor(
      decision.sizeUsdc,
      state.cash,
      state.weightRoom(SYMBOL),
      BigInt(state.hello.fees.min_notional_quote_units),
      state.hello.capital.quote_scale,
    );
    if (size === 0n) {
      brain.mode = '';
      return [];
    }
    const order: BuyInput = {
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: size,
      max_slippage_bps: PARAMS.maxSlippageBps,
    };
    return [order];
  },

  onDone(state: BarsState): void {
    // Diagnostics only (stdout carries replies alone): what the run ended with.
    const equity = Number(state.equity) / 10 ** state.hello.capital.quote_scale;
    console.error(`done: final equity ${equity.toFixed(6)} USDC after ${state.seq + 1} batches`);
  },
});
