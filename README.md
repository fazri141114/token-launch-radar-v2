# token-launch-radar-v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/fazri141114/token-launch-radar-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/fazri141114/token-launch-radar-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launchline: a token launch radar that ranks the 198 pre-token protocols in make.fun's sealed DefiLlama snapshot by implied value — launch value from a Huber size curve fitted on 73 clean priced peers, times launch odds from a ridge logistic fit on 518 dated peers. Every model term survives two held-out tests (leave-one-out / ten-fold and walk-forward) or it is dropped, both placebo terms are rejected, all 758 protocols are accounted for in one ledger, and each row carries a costed farm plan with gas, friction, carry and a net-per-hour verdict.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later, standard library only. The program writes `board.json`, `data.js`, copies `dashboard/` and `screenshots/`, and builds `dossier.json` with the vendored make.fun library.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
