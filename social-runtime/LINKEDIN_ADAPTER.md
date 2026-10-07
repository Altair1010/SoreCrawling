# LinkedIn Comment Adapter — Production Spec

## Goal

Read LinkedIn post comments in the background after a one-time user login, without Computer Use controlling the user's active browser and without storing LinkedIn passwords or exporting the HttpOnly `li_at` cookie.

## Evidence basis

Primary public API alternative:
- LinkedIn Comments API supports reading comments and nested comments, but member read permission `r_member_social_feed` is restricted to select developers.

Private read donors:
- `mguttmann/linkedin-internal-api`: verified Voyager read `GET /voyager/api/feed/comments?q=comments&updateId=<activity-urn>`.
- `vicnaum/linkedin-toolkit`: current Voyager auth/session semantics and rate-limit/challenge quirks.
- Current clients also expose `voyagerSocialDashComments` GraphQL operations, so production must tolerate REST endpoint drift.

## Architecture

`CLI -> queue -> worker -> linkedin-adapter -> dedicated linkedin-edge profile -> Voyager read -> normalize -> Markdown/JSON`

### Session
- dedicated profile: `profiles/linkedin-edge`
- interactive login only: `linkedin-login.js`
- headless background thereafter
- `li_at` remains HttpOnly inside the browser profile
- CSRF is read fresh from `JSESSIONID` inside the logged-in page
- Voyager fetch uses `credentials: include`
- no password/cookie export file

### Comment acquisition
1. Resolve `urn:li:activity:<id>` from the supplied URL or current page.
2. Resolve the owner public identifier from the post URL/DOM.
3. Attempt Voyager REST `feed/comments` with collection pagination.
4. Simultaneously capture live `feed/comments` and `voyagerSocialDashComments` responses.
5. Expand safe read-only UI controls (load/show/view/see more comments/replies) headlessly to provoke additional read responses.
6. Union + deduplicate comments by canonical URN/comment ID.
7. Normalize known LinkedIn comment URN variants before hierarchy reconstruction.
8. Never invent parent relationships when the response does not expose one.

### Pagination
Supported signals:
- `paging.links[rel=next]`
- `paging.start/count/total`
- bounded fallback start/count pagination

If the direct REST endpoint drifts, captured current-client payloads are used. If neither path yields comments, fail explicitly as `LINKEDIN_COMMENTS_ENDPOINT_UNAVAILABLE`; never return an unexplained empty success.

### Output
`outputs/LinkedIn/<owner_username>/<job-id>.md`
with sibling JSON.

Markdown uses the same visible tree convention:
`@L1 -> └─ @L2 -> └─ @L3`

### LinkedIn safety
Independent state:
- `state/linkedin-safety.json`
- `state/linkedin-profile.lease.json`

Defaults:
- action jitter: random 1–5 s
- soft request pacing: 15/min
- local breakers: 25/min, 200/10min
- 429: immediate cooldown, no retry storm
- 401: AUTH_REQUIRED
- 403: resource/permission error, not automatically session expiry
- security verification/challenge: HUMAN_REQUIRED
- one profile, one lease

These are local engineering guardrails, not claims about LinkedIn platform quotas.

## Non-goals

- no posting, liking, following, messaging, or mutation operations
- no CAPTCHA/challenge bypass
- no proxy rotation
- no fingerprint evasion
- no credential scraping/export
