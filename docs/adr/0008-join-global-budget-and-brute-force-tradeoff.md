# ADR 0008: Keep Pre-Lookup Global Join Rate Budget and IPv6 /64 Normalization

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

`POST /api/join-requests` guards 5-character Crockford Base32 invitation codes ($32^5 \approx 33.5\text{M}$ combinations, 10-minute TTL) using per-IP, per-actor, per-session, and global (`JoinGlobalPerMinute = 100`) sliding-window budgets in `SessionRegistry`. When `directJoin` (quick pair) is enabled, a valid guess pairs immediately without host approval.

Previously, `SessionEndpoints` passed the raw `RemoteIpAddress?.ToString()` to `SessionRegistry`, allowing an attacker with a single IPv6 `/64` allocation to rotate interface identifiers and bypass per-IP limits. Additionally, any distributed attacker across multiple subnets can exhaust `join:global`.

## Considered Options

1. **Keep pre-lookup `join:global` check/charge (default 100/min), make it configurable, normalize IPv6 `/64`, and emit warning + metric.**
2. **Charge `join:global` only on failed/invalid code attempts.**
   - Rejected because once the global failure budget is exhausted, checking the invitation dictionary first either turns `429` vs `200` into an unlimited-rate brute-force oracle across multiple IPs, or blocks valid requests identically to Option 1.
3. **Significantly raise or remove `JoinGlobalPerMinute` by default.**
   - Rejected as a default because raising the global cap weakens brute-force protection for `directJoin` sessions on public deployments; operators who run large events can raise `PeerDrop:Limits:JoinGlobalPerMinute` explicitly.

## Decision Outcome

Chosen option: **Option 1** — keep pre-lookup `join:global` enforcement in `SessionRegistry`, normalize client IPs via `ClientIp.GetPartitionKey` (aggregating IPv6 addresses to `/64` so exhausting `JoinGlobalPerMinute` requires ~20 distinct `/64` prefixes at `JoinPerIpPerMinute = 5`), keep `PeerDrop:Limits:JoinGlobalPerMinute` configurable (default `100`), log a warning, and record `peerdrop.ratelimit.rejected{policy="pairing-global"}` when the global bucket is exhausted.

### Consequences

- **Pros:** Preserves strict brute-force resistance for `directJoin` codes with zero oracle leakage; raises the DoS bar from single-IPv6 rotation to ~20 distinct `/64` networks; gives operators visibility via logs and metrics.
- **Cons:** A distributed attack across enough distinct `/64` prefixes can still trigger `429` for legitimate joiners while the attack lasts; reducing this DoS surface further (such as longer quick-pair codes) is deferred to a separate change.
