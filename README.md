# SoreCrawling (sorc)

SoreCrawling is a private, read-only social research crawling runtime standardized as an independent tool.

## Current 1.0.0 platform set

- Threads — persistent Edge profile + Threads web GraphQL
- LinkedIn — persistent Edge profile + Voyager REST/live capture
- X/Twitter — x-tweet-fetcher provider wrapper with dedicated persistent Edge fallback
- Facebook — SocialCrawl API provider wrapper

## Runtime invariants

- Background/headless collection only.
- No foreground takeover, OS-level mouse/keyboard control, or Computer Use during crawling.
- Visible native Edge is allowed only for explicit one-time manual login bootstrap.
- Read-only ingestion; no publishing or remote mutation.
- Persistent queue, checkpoints, crash recovery, safety isolation, and explicit completeness semantics.
- Completeness is `complete | partial | unknown`; HTTP 200 alone is never proof of exhaustion.

## CLI

```powershell
npm install
npm link

sorc threads <post-url>
sorc linkedin <post-url>
sorc twitter <post-url>
sorc facebook <post-url>

sorc login
sorc linkedin-login
sorc twitter-login

sorc start
sorc stop
sorc status
```

## Verification

```powershell
npm test
npm run check
npm run verify
```

## Repository layout

- `social-runtime/` — queue, worker, safety, platform adapters, login bootstrap, tests
- `external/x-tweet-fetcher/` — vendored X/Twitter donor used by the current adapter
- `VERSION` — canonical runtime version

## Naming

Canonical product name: **SoreCrawling**  
Canonical shorthand and CLI name: **sorc**

Future MCP/API surfaces must use the `sorc_` prefix, for example:

- `sorc_find`
- `sorc_endpoint`
- `sorc_request`
- `sorc_collect`
- `sorc_status`

## Scope

SoreCrawling is focused on social research. The upgrade program targets Tier 1 + Tier 2 sources only:

Tier 1: Threads, LinkedIn, X/Twitter, Facebook  
Tier 2: TikTok, Instagram, YouTube, Reddit
