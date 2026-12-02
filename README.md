# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Banxia8023/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Banxia8023/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A trading bot for the make.fun bounty "Race a tokenized stock trading bot live for 24 hours". One self-contained Node 22 program (`main.ts`, standard library only plus the kit's vendored shim) that trades tokenized US stocks (NVDAx and TSLAx) against USDC, minute by minute, with $1,000 of paper money.

## Strategy

On the frozen dev window NVDAX rose +0.21% (9.4 bps one-minute volatility) and TSLAX +1.33% (5.0 bps), against QQQX +0.54% and SPYX +0.22%. Every fill pays 10 bps fee + 5 bps slippage plus pool impact, so a round trip costs about 30 bps of the amount traded and no minute-level signal in bars this flat earns that back reliably. Places pay the top 50 of well over a thousand entries, so the bot concentrates on the two highest-beta names and keeps trading costs as small as the rules allow:

- **Bar 0:** buy a $492 core in each of NVDAX and TSLAX (each under the 50%-of-equity weight cap), leaving $16 cash.
- **Rotation:** eleven small cycles alternate between the two names — sell a $20 slice, buy $20 back three bars later. With the two core buys that is 24 filled trades, clearing the 20-trade race bar, while the whole rotation costs well under a dollar. All cycles finish inside the first ~120 bars; afterwards the bot holds both cores to the end.
- **Robustness:** `max_slippage_bps = 150`; fills are read back, a rejected step retries on later bars with a fresh client id (up to thirty tries), steps run strictly in order, and every buy is capped by cash on hand and weight room.

Confirmed by the kit's own grade-local on the dev window: **net PnL +$2.42, 24 trades, 0 rejected, 2.44% maximum drawdown**, action log reproduced byte for byte on regrade. The dev gate needs PnL above $0 and the race bar needs at least 20 trades with at most 25% drawdown: both clear.

## Files

- `main.ts` — the bot (speaks `agent-fun/bars-replay/v1` through the shim)
- `vendor/makefun-bars.ts` — the kit's bot shim, byte-identical to `sdk/makefun-bars.ts` in the competition kit

## Run it

Grade it on the dev window the way the server does:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot <repo dir>
```
