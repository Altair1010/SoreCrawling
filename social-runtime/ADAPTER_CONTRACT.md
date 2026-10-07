# SoreCrawling Social Adapter Contract 1.0.0

All first-class social adapters expose:

- `collect(url, job)`
- `parseCards(raw)`
- `toMarkdown(raw, rows)`

The worker finalizes every adapter result through `adapter-contract.js`.

## Result envelope

Canonical fields:

- `contractVersion`
- `platform`
- `jobId`
- `url`
- `ownerUsername`
- `provider { primary, used, fallbackUsed, detail }`
- `comments[]`
- `hierarchy { l1, l2, l3, maxDepth }`
- `pagination { style, pages, complete, cursor, capHit, reason }`
- `completeness { status, proven, expected, collected, gap, basis, reason }`
- `checkpoint`
- `telemetry`

## Completeness semantics

`complete` means the adapter has positive evidence of exhaustion under its transport contract. It is not inferred merely because a provider returned HTTP 200 or returned zero rows.

`partial` means there is positive evidence of missing material, a page cap, an unexhausted cursor, or a reply-counter gap.

`unknown` means the transport/provider does not expose enough evidence to prove either completeness or a concrete gap.

Zero rows are only a proven complete result when the adapter has an independent zero expectation or equivalent exhaustion proof.

## Errors

Platform errors retain a platform prefix for operator diagnosis and may additionally carry a generic code. Runtime-blocking errors carry `blocked=true`, `blockState`, and `resumeAllowed`.

Important categories include:

- `AUTH_REQUIRED`
- `PROVIDER_AUTH_REQUIRED`
- `PROVIDER_BUDGET_EXHAUSTED`
- `HUMAN_REQUIRED`
- `PLATFORM_RISK_HOLD`
- `COOLDOWN`
- `LOCAL_CIRCUIT_BREAKER`
- `PROFILE_BUSY`
- `PROVIDER_UNAVAILABLE`
- `PROVIDER_TIMEOUT`
- `PROVIDER_INVALID_RESPONSE`
- `RESOURCE_NOT_FOUND`
- `EMPTY_RESULT_INCONSISTENT`

## Checkpointing

Adapter checkpoints live under `state/checkpoints/`. They are job-scoped and platform-scoped. On worker restart, stale `running` entries are reconciled: ordinary work is returned to `pending`, while prepared terminal transitions are finalized when their durable evidence is present. Requeued adapters resume from their checkpoint where supported.

Checkpoint files are deleted only after successful worker finalization: canonical outputs have been durably committed and the queue item has transitioned from `running` to `done`. A failed output/finalization step retains the checkpoint for recovery. Startup recovery recognizes prepared terminal transitions so a crash after output commit but before the queue rename does not force duplicate execution.

Adapters may optionally expose `shutdown()`; the worker calls it during graceful shutdown so persistent sessions/profile leases can be released.
