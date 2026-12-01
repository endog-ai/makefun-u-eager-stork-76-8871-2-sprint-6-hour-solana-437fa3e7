# solana-memecoin-paper-bot-20261130

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/endog-ai/makefun-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/endog-ai/makefun-u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Early-launch momentum sniper for pump.fun paper trading: it buys a fresh Solana memecoin curve in its first slots only when the creator barely bought in (≤0.5 SOL), at least one real buyer is already on the tape, and at most two distinct buyers are crowding it; it exits within 3 slots with a tight 1% buy-slippage cap that refuses to chase pumps, takes half off at +5%, and tops up sub-0.01 SOL positions so every round trip clears the guardrail's 0.01 SOL buy floor. Dev-window grade: +0.010 SOL net PnL, 69 counted mints, 82 round trips, 15.9% win rate, 0.7% max drawdown.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/replay/v2 protocol on stdin (run by the grader as `node /bot/main.ts`). Grade it locally with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=v6hdjfv5&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
