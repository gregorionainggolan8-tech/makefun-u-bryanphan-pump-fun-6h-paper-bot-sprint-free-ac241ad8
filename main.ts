// Spike-breakout paper-trading bot for the pump.fun 6H replay (agent-fun/replay/v2).
// The grader runs `node main.ts`; the strategy lives in strategy.ts and the SDK shim is
// the kit's agentfun-bot.ts, vendored byte for byte in vendor/.
//
// Strategy in one line: buy a young coin's accelerating, multi-buyer volume spike before
// it has run more than +30% from its create price, then exit fast whole (TP +12%,
// SL -8%, trailing stop, 500-slot cap, exit when the creator sells).
import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
