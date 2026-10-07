# TS-S Evidence — Threads_cli Account Safety Retrofit

Date: 2026-10-04 (Asia/Bangkok)

## Promotion state
TS-S: PASS

## Implemented phases
- T-S1 Safety Core — PASS
- T-S2 Challenge Detection — PASS
- T-S3 Bounded full_traverse — PASS
- T-S4 Safe Checkpoint/Resume — PASS

## Enforced invariants
ONE_PROFILE_ONE_LEASE; NO_AUTO_AUTH; NO_CHALLENGE_BYPASS; NO_PROXY_ROTATION; NO_FINGERPRINT_EVASION; NO_RETRY_STORM; FAIL_CLOSED; NO_SECRET_LOGGING; EXPLICIT_RESUME; PROFILE != AUTH.

## Runtime states
AUTH_REQUIRED; HUMAN_REQUIRED; PLATFORM_RISK_HOLD; COOLDOWN; BUDGET_EXHAUSTED; PROFILE_BUSY.

## Certification evidence
- All active JavaScript files passed `node --check`.
- Synthetic TS-S state-machine tests passed.
- HUMAN_REQUIRED is resumable only with explicit approval.
- PLATFORM_RISK_HOLD is persisted and has resumeAllowed=false.
- HTTP 429 persists cooldown and cannot be force-cleared.
- Single-owner profile lease rejects a second owner.
- blocked queue is distinct from failed queue.
- Non-resumable blocked-job proof exited non-zero.
- AUTH_REQUIRED blocked-job proof requeued only with an approval receipt.
- Live headless smoke using the dedicated authenticated Edge profile reached Threads Home successfully.
- Live smoke consumed 0 GraphQL requests and 0 traversal rounds.
- No challenge, cooldown or human hold was present after live smoke.
- No active lease remained after the smoke.
- All legacy direct Playwright exploratory entrypoints are fail-closed by `legacy-browser-disabled.js`.
- Supported browser paths are: interactive `login.js`, production `cli.js -> worker.js -> threads-graphql-adapter.js`, bounded `full-traverse.js`, and the diagnostic `smoke-ts-s.js`.

## Defensive local defaults
- rolling window: 10 minutes
- GraphQL calls: 120/window
- traversal rounds: 160/window
- launches: 6/window
- per-parent GraphQL pages: 30
- default cooldown: 15 minutes
- stale lease timeout: 30 minutes

These are local defensive budgets, not assertions about Meta/Threads platform thresholds.

## Operational state after promotion
Worker restarted successfully with no pending/running/failed/blocked jobs and the pre-existing completed jobs preserved.

## Rollback evidence
Pre-change snapshot: `logs/ts-s-prechange-20261004`.

## Repository note
`F:\Codex\SoreCrawling\social-runtime` is not inside a Git repository, so there is no TS-S Git commit to record.
