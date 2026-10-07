# Threads request-budget research and TS-S v3 policy

Date: 2026-10-04

## Evidence conclusion

There is no verified public numeric quota for the private web endpoint used by the crawler (`threads.com/api/graphql`). Do not label any local threshold as a Threads platform limit.

Meta's official Threads API is a different interface (`graph.threads.net`) and provides documented quota/usage mechanisms. Its published limits can be used only as an order-of-magnitude reference, not transferred as a private-Web-GraphQL quota.

Community evidence shows account-risk reports for reverse-engineered/private API automation, especially mutation-heavy follow/like behavior. This supports conservative pacing and fail-closed platform-signal handling, but it does not establish a read-only numeric threshold.

## TS-S v3

GraphQL controller:
- rolling timestamps, not a fixed reset bucket;
- soft target: 18 requests/minute;
- hard local circuit breaker: 30 requests/minute;
- hard local circuit breaker: 300 requests/10 minutes;
- minimum spacing: 250 ms;
- HTTP 429: honor Retry-After when supplied;
- HTTP 429 without Retry-After: exponential backoff from 60 seconds up to 60 minutes;
- unusual activity / checkpoint / CAPTCHA: existing fail-closed behavior remains unchanged.

The hard thresholds are engineering circuit breakers only. They are not claims about Threads limits.

## Policy migration

The former 120 requests / 10 minutes rule was a local arbitrary guardrail. A cooldown caused solely by that retired local rule is cleared when migrating policy v2 -> v3. Platform-derived cooldowns and human/platform-risk holds are never automatically cleared.

## Root discovery correction

Top and Recent root discovery must use separately captured fresh request templates from the Threads UI. Do not assume that editing a TOP request's variables creates an equivalent RECENT request.
