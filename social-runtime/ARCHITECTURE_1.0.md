# SoreCrawling Social Runtime 1.0 Architecture

## Control flow

```
CLI
  -> persistent filesystem queue
  -> background worker
  -> platform runtime registry
  -> adapter
  -> platform-native provider/session
  -> normalize + completeness proof
  -> Markdown + JSON
```

First-class platforms:

- Threads
- LinkedIn
- X/Twitter
- Facebook

## Threads

Transport: authenticated persistent Edge profile + captured Threads web GraphQL request templates.

Capabilities: TOP/RECENT template capture, Relay cursor pagination, L1/L2/L3 recovery, direct-reply gap accounting, per-parent page caps, independent safety state and profile lease.

## LinkedIn

Transport: authenticated persistent Edge profile + Voyager REST, with live response capture fallback.

Capabilities: next-link and start/count pagination, checkpointed direct payloads, UI expansion for read-only response capture, reply-counter gap accounting, independent safety state/profile lease.

## X/Twitter

Transport provider: x-tweet-fetcher 3.1.0.

Provider routing remains native to x-tweet-fetcher: FxTwitter for root metadata and Nitter/browser for replies. SoreCrawling adds queue lifecycle, checkpoints, safety pacing, normalized hierarchy, provider receipt, explicit completeness state, and canonical output.

Because x-tweet-fetcher does not expose a public pagination-exhaustion receipt for reply fetches, SoreCrawling does not fabricate one. Results remain `unknown` unless a zero expectation proves completion; known shortfalls are `partial`.

## Facebook

Transport provider: SocialCrawl Facebook endpoints.

SoreCrawling reads the API key from `SOCIALCRAWL_API_KEY` at request time; the runtime may populate process environment state from the local root `.env`, but secret values are never logged or emitted. The adapter uses cursor pagination, reuses a root `feedback_id` when available, uses per-comment reply expansion tokens, checkpoint/resume, deterministic idempotency keys for billable GET replay safety, nested reply recovery, and explicit completeness/gap accounting.

Automatic retries of timeout-ambiguous billable calls are disabled.

## Durability and lifecycle

The worker reconciles stale `running` jobs on restart. Ordinary running work is requeued; a prepared `done` transition with durable Markdown/JSON is finalized without replay; a prepared `done` whose outputs are missing is requeued. Platform checkpoints survive collection/finalization failures and are cleared only after the durable `done` transition.

File replacement is temp-write + file fsync + durable path commit. On Windows, `durableRename` calls the packaged native `sorc-durable-move.exe`, which P/Invokes `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH`. On non-Windows systems the commit is rename + destination-file fsync + parent-directory fsync. Windows additionally fsyncs the destination and a per-directory barrier file as defense in depth after the native write-through move.

Graceful SIGINT/SIGTERM or CLI stop processing invokes adapter shutdown hooks; this closes the shared Threads context and releases its profile lease. Browser-profile lease validation is PID-aware on the local host: a live owning PID remains authoritative, while a dead local PID permits stale-lease cleanup without waiting for the full lease timeout.

## Foreground-control boundary

- Normal collection, smoke checks, resume, and background workers run headless.
- Runtime code must not use OS-level mouse/keyboard control, foreground window takeover, or Computer Use.
- Playwright DOM interactions are permitted only inside the hidden headless browser context; they do not control the user's system pointer or keyboard.
- A visible native Edge window is permitted only for an explicit one-time manual login command (`login`, `linkedin-login`, `x-login` / `twitter-login`). The user performs authentication manually; automation does not type credentials or solve challenges.
- After login, that dedicated window is closed and the persisted profile is reused by background workers.

## Safety boundaries

Each platform has independent state. A hold/cooldown on one platform does not stop the others.

The runtime does not implement challenge bypass, proxy rotation, fingerprint evasion/spoofing, credential extraction, automatic password login, or retry storms.
