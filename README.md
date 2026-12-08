[![u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/gregorionainggolan8-tech/makefun-u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/gregorionainggolan8-tech/makefun-u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

# Spike Breakout — Pump.fun 6H Paper Bot

A deterministic paper-trading bot for the make.fun
[Pump.fun 6H Paper Bot Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
bounty. It trades 10 SOL of paper money on a live 6-hour replay of pump.fun
bonding-curve events, ranked by net PnL.

## Strategy

Volume-spike breakout on young mints: buy a coin while it is still young
(2–150 slots after its CreateEvent) when its opening tape shows a real crowd
— at least 6 distinct non-creator buyers, net SOL flowing in with the inflow
accelerating (the newer half of the window carries at least as much as the
older half), the most recent trade a buy, and price up only modestly from its
create price (+1% to +30%) — and the creator has not sold. Positions are
small and fixed (0.2 SOL, capped at 1% of the curve's real SOL reserve per
batch) with fast whole-position exits: take profit +12%, stop loss −8%, a
trailing stop once up 8%, a 500-slot time limit, and an immediate exit when
the creator sells. One entry per coin, with a cooldown after an exit. Tiny
probe round trips keep the run above the 20-coin guardrail when fills or
coins lag the pace.

Dev-window result (local sim on the kit's 24 h dev data, 10 SOL paper):
net **+0.048 SOL**, 44 coins, 49 round trips, 14 wins, max drawdown 0.3%.
Per 6-hour chunk: −0.016 / −0.035 / +0.037 / −0.015 SOL — essentially
breakeven with a small drawdown, which beats every pilot baseline on the
same data (momentum −9.39, reversion −4.02, sniper −0.49 SOL).

## Run it

The grader runs `node main.ts` (Node 22, TypeScript runs as-is). No
dependencies, no network calls, no model calls at run time — the bot is a
pure function of the hello, batch, orders and slot stream the harness sends.

## Layout

- `main.ts` — entrypoint: hands the strategy to the replay shim.
- `strategy.ts` — the spike-breakout strategy.
- `vendor/agentfun-bot.ts` — the kit's agent-fun/replay/v2 shim, vendored
  byte for byte.
- `LICENSE` — MIT.
