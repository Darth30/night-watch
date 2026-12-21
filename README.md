# night-watch

A two-agent [Omega](https://github.com/future-agi/omega) team that watches perp markets overnight, survives being killed at any step, and writes a morning risk report.

- **Scout** fetches read-only market data (Hyperliquid `metaAndAssetCtxs`) and saves a snapshot each cycle.
- **Risk Analyst** scores risk deterministically (funding, open-interest spike, mark/oracle basis), explains the flags in at most four sentences, and records findings.

No exchange keys, no orders. Configuration comes only from environment variables.

## Quick start

Requires Node >= 22.18.

```sh
npm ci
cp .env.example .env            # optional
MARKET_SOURCE=fixture CYCLE_MINUTES=0.01 npm start -- --max-cycles 3
npm run status
```

Commands (`node src/index.js ...`):

| Command | What it does |
| --- | --- |
| `run [--night YYYY-MM-DD] [--max-cycles N]` | Run or resume tonight's watch. Without `--night`, a night that has no morning report yet is resumed first, even after the UTC date has changed. A finished night exits with "already has a morning report". |
| `status` | Show the night cursor and the nightly schedule. |
| `report [--night YYYY-MM-DD]` | Rebuild the morning report from saved findings. |

The analyst uses a deterministic rules writer by default. Set `OMEGA_LIVE_MODEL=<vendor>:<model>` to use a real model through Omega's `createLiveModel`.

## One cycle

`input -> fetch_markets (3 attempts, 2 s backoff) -> save_snapshot -> score_risk -> analyst -> append_findings -> final`, one step per superstep.

## Crash safety

- On every `workflow.checkpointed` event the checkpoint is written to `state/checkpoint.json` (temp file + rename) and appended to `state/checkpoints.jsonl`.
- Before a cycle, a checkpoint for the same cycle id is resumed instead of started over, and cleared after success.
- Tool calls are journaled in `state/tool-journal.json`, so a resume does not re-run finished tool calls.
- `state/night.json` holds the night cursor `{night, startedAt, nextCycle, completed, failed, done}`. Cycle N starts at `startedAt + N * CYCLE_MINUTES`.
- `state/nightly.schedule.json` (`{lastNight, lastRunAt}`) is written only after the morning report.

See it happen:

```sh
npm run demo:crash
```

It starts a cycle whose model never answers, sends SIGKILL during the analyst step, restarts, and prints that only `analyst, append_findings, final` ran again and the market source was not called.

## Output

- `runs/<night>/steps.jsonl` and `runs/<night>/run.log`: step events and readable log lines.
- `runs/<night>/morning-report.md`: a short plain-English summary, cycles, hours covered (real time from the first to the last cycle in the log), alerts, per-coin table with first and last price and overnight change, top alerts, how close each coin came to each alert limit (only on a night with no alerts), latest analyst notes, and a comparison with the last five nights from Omega memory (`state/memory.json`).

## Configuration

See [.env.example](.env.example): `MARKET_SOURCE`, `WATCHLIST`, `FUNDING_ALERT`, `OI_SPIKE_PCT`, `BASIS_BPS`, `CYCLE_MINUTES`, `NIGHT_HOURS`, `FETCH_BACKOFF_MS`, `OMEGA_LIVE_MODEL`.

## Deploy

`deploy/nightwatch.service` (systemd) and `deploy/crontab.example` (cron). Both are safe to start repeatedly.

## Development

```sh
npm test        # node --test test/*.test.js
npm run lint
npm run coverage   # writes coverage/lcov.info for SonarQube Cloud
```

CI runs lint, coverage and a SonarQube Cloud scan (`SONAR_TOKEN` secret required).

## Built with

- **Tirion by Sonar**, the main build tool: it wrote the project's code, running Claude Sonnet 5.5 through Claude Code.
- **Claude Code**, a supporting tool: setup, checking the build, pushing to GitHub, suggesting fixes, and the service that restarts a night after a crash.
- [Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`, `-sdk`, `-memory`), the agent framework.

## License

MIT
