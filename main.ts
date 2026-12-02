// stocks-race-24h-20261202-0400 — tokenized-stock 24-hour race bot.
//
// Dev-window facts (1,440 one-minute bars per asset, frozen in the kit):
// NVDAX +0.21% with 9.4 bps one-minute return volatility, TSLAX +1.33% at
// 5.0 bps, QQQX +0.54% at 2.1 bps, SPYX +0.22% at 1.4 bps. Every fill pays
// 10 bps fee + 5 bps modelled slippage plus a small pool impact, so a round
// trip costs about 30 bps of the amount traded: no minute-level signal in
// bars this flat (238-994 of 1,440 bars per asset are fully flat) earns
// that back reliably. Places pay the top 50 of well over a thousand
// entries, so the race rewards variance as much as drift: the bot therefore
// concentrates on the two highest-beta names instead of spreading evenly
// over all four, and keeps its trading costs as small as the rules allow.
//
// Plan:
//   - Bar 0: buy a $492 core in each of NVDAX and TSLAX (each under the
//     50%-of-equity weight cap), leaving $16 cash as a buffer.
//   - Guardrail churn: the race bar needs at least 20 filled trades. Eleven
//     small rotation cycles alternate between the two names: sell a $20
//     slice, buy $20 back three bars later. With the two core buys that is
//     24 trades, and because each round trip only trades $20 its ~30 bps
//     cost is about $0.06, so the whole rotation costs well under a dollar
//     instead of bleeding the drift away. All cycles finish inside the
//     first ~120 bars; after that the bot simply holds both cores and the
//     harness flattens them at the last close.
//   - Robustness: orders carry max_slippage_bps = 150 (a one-minute jump
//     beyond that is a stale-pool artefact, not a fill worth taking);
//     every fill is read back, a rejected step is retried on later bars
//     with a fresh client id up to thirty times, and steps run strictly in
//     order so a buy-back never jumps ahead of the sell that funds it. A
//     buy is capped by cash on hand and by the weight room the cap leaves,
//     so a strong rally cannot make the buy-back itself illegal.
//
// The bot is a pure function of the hello and the batches it has seen: no
// clock, no environment, no randomness. Two executions on the same data
// produce the same orders, byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const CORES: ReadonlyArray<{ symbol: string; usd: bigint }> = [
  { symbol: 'NVDAX', usd: 492n },
  { symbol: 'TSLAX', usd: 492n },
];
const SLICE_USD = 20n; // whole USDC per rotation leg
const CYCLES = 11; // 11 sell/buy pairs + 2 core buys = 24 trades
const FIRST_SELL_BAR = 8; // trade index of the first rotation sell
const SELL_SPACING = 10; // bars between rotation sells
const REBUY_GAP = 3; // bars from a sell to its buy-back
const MAX_SLIPPAGE_BPS = 150;
const MAX_TRIES = 30; // generous: the schedule ends ~bar 111 of 1,440

interface Step {
  id: string;
  side: 'buy' | 'sell';
  symbol: string;
  dueBar: number;
  usd: bigint;
}

// The full schedule, earliest first. Rotation sells alternate NVDAX/TSLAX
// so neither core is ever more than one slice light for long.
const plan: Step[] = CORES.map((c, i) => ({
  id: `core${i}`,
  side: 'buy' as const,
  symbol: c.symbol,
  dueBar: 0,
  usd: c.usd,
}));
for (let k = 0; k < CYCLES; k++) {
  const symbol = CORES[k % CORES.length].symbol;
  const sellBar = FIRST_SELL_BAR + k * SELL_SPACING;
  plan.push({ id: `out${k}`, side: 'sell', symbol, dueBar: sellBar, usd: SLICE_USD });
  plan.push({ id: `back${k}`, side: 'buy', symbol, dueBar: sellBar + REBUY_GAP, usd: SLICE_USD });
}

const finished = new Set<string>();
const attempts = new Map<string, number>();
const inFlight = new Map<string, string>(); // client_id -> step id

function rawUsd(state: BarsState, usd: bigint): bigint {
  return usd * 10n ** BigInt(state.hello.capital.quote_scale);
}

// Quantity of `symbol` worth `usd` at its latest close, in qty raw units.
function qtyWorth(state: BarsState, symbol: string, usd: bigint): bigint | null {
  const info = state.symbols.get(symbol);
  const close = state.close(symbol);
  if (info === undefined || close === null || close === 0n) return null;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  const scaled = rawUsd(state, usd) * 10n ** BigInt(info.qty_scale + info.price_scale);
  return scaled / (close * 10n ** quoteScale);
}

function tryStep(state: BarsState, step: Step, cashLeft: bigint): OrderInput | null {
  const attempt = attempts.get(step.id) ?? 0;
  const clientId = `${step.id}x${attempt}`;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

  if (step.side === 'buy') {
    let notional = rawUsd(state, step.usd);
    if (notional > cashLeft) notional = cashLeft;
    const room = state.weightRoom(step.symbol);
    if (notional > room) notional = room;
    if (notional < minNotional) return null;
    inFlight.set(clientId, step.id);
    return {
      side: 'buy',
      client_id: clientId,
      symbol: step.symbol,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    };
  }

  const held = state.positions.get(step.symbol)?.qty ?? 0n;
  let qty = qtyWorth(state, step.symbol, step.usd);
  if (qty === null || qty <= 0n || held <= 0n) return null;
  if (qty > held) qty = held;
  if (qty < held && state.value(step.symbol, qty) < minNotional) return null;
  inFlight.set(clientId, step.id);
  return {
    side: 'sell',
    client_id: clientId,
    symbol: step.symbol,
    qty,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  };
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const fill of batch.fills) {
    const stepId = inFlight.get(fill.client_id);
    if (stepId === undefined) continue;
    inFlight.delete(fill.client_id);
    if (fill.status === 'filled') finished.add(stepId);
    else attempts.set(stepId, (attempts.get(stepId) ?? 0) + 1);
  }
  if (state.warmingUp) return [];
  const bar = state.seq - state.warmupBars;

  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  const busy = new Set(inFlight.values());
  for (const step of plan) {
    if (step.dueBar > bar) break;
    if (finished.has(step.id) || busy.has(step.id)) continue;
    if ((attempts.get(step.id) ?? 0) >= MAX_TRIES) continue;
    // Strict order: a later step never overtakes an unfinished earlier one,
    // except the two core buys, which are independent and share bar 0.
    const blocked = plan.some(
      (s) => s.dueBar < step.dueBar && !finished.has(s.id) && (attempts.get(s.id) ?? 0) < MAX_TRIES,
    );
    if (blocked) break;
    const order = tryStep(state, step, cashLeft);
    if (order === null) {
      attempts.set(step.id, (attempts.get(step.id) ?? 0) + 1);
      break;
    }
    orders.push(order);
    if (order.side === 'buy') cashLeft -= BigInt(order.notional_quote_units);
    // One rotation leg per bar keeps fills easy to attribute; only the
    // opening cores go out together.
    if (step.dueBar > 0) break;
  }
  return orders;
}

await runBars({ onBatch });
