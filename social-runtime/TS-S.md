# TS-S — Threads_cli Account Safety Retrofit

Status: implemented locally.

## Invariants
- ONE_PROFILE_ONE_LEASE
- NO_AUTO_AUTH
- NO_CHALLENGE_BYPASS
- NO_PROXY_ROTATION
- NO_FINGERPRINT_EVASION
- NO_RETRY_STORM
- FAIL_CLOSED
- NO_SECRET_LOGGING
- EXPLICIT_RESUME
- PROFILE != AUTH

## Runtime states
AUTH_REQUIRED; HUMAN_REQUIRED; PLATFORM_RISK_HOLD; COOLDOWN; LOCAL_CIRCUIT_BREAKER; PROFILE_BUSY.

## TS-S v4 action jitter

All automated platform-facing actions pass through `safety.beforeAction(kind)`.

Configured policy:
- enabled: true
- random delay: 1,000–5,000 ms inclusive
- distribution: uniform CSPRNG via `crypto.randomInt`

Instrumented action classes:
- navigation
- UI click / expansion
- UI scroll
- GraphQL request

Local-only operations such as checkpoint/file writes are not delayed.

This jitter is a load-smoothing / safety pacing mechanism. It must not be used or described as fingerprint evasion or challenge bypass.

Minimal telemetry persisted:
- action kind
- selected delay
- timestamp

Request bodies, cookies and tokens are not logged.

## GraphQL adaptive pacing

- soft target: 18 requests/minute
- hard local circuit breaker: 30 requests/minute
- hard local circuit breaker: 300 requests/10 minutes
- HTTP 429: honor Retry-After when present
- otherwise exponential backoff
- platform challenge/unusual-activity signals remain fail-closed

These local thresholds are engineering guardrails, not claims about Threads private GraphQL quotas.

## Pagination contract

The private Threads web GraphQL crawler uses Relay-style pagination:
- reads `page_info.end_cursor`
- checks `page_info.has_next_page`
- sends the returned cursor as request variable `after`

It does not consume Graph API-style `paging.cursors.after` because that is not the response shape exposed by the current private web GraphQL operations.

## Endpoint conservation

Current conservation mechanisms:
- reuse captured request templates rather than rediscovering endpoints on every page;
- capture TOP and RECENT operation templates once per run;
- cursor deduplication prevents replaying the same pagination cursor;
- exhaustive jobs checkpoint completed parents;
- exhaustive resume defaults to nested-only and does not refresh root unless explicitly requested;
- no proxy/endpoint rotation.

This is conservation-by-reuse/checkpointing, not a separate endpoint-discovery subsystem.
