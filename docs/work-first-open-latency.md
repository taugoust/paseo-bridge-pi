# Work first-open latency (#97)

## Private before/after measurement

Baseline: `0224a904` (`origin/main` before the fix). Node v24.22.3,
`nice -n 10`, 240-second timeout. Both versions ran alternately against **the same
sanitized 2,500-record registry copy under `/tmp` (ZFS)**, with two warm-up rounds
and ten measured rounds per version/page. Medians use the mean of the middle two
samples. This is the report's private-copy approach, not a live-daemon test.

The actual bridge Agents handler, correlation, descendant verification, registry
reader and ReadBudget ran. Daemon target refresh, descriptor lookup and Pi list
transport were fixed zero-I/O stand-ins. Page 1 returned 50 copied public identity
rows; page 2 returned ten. Rows were stale, so there were no live descendant
transports. The selective final verification still reopened all 50/10 matching
record files. These are isolated bridge-handler timings, **not browser or live
Pi/daemon timings**, and not a replay of the report's earlier browser inventory.

| Agents page     | Before median (range), ms | After median (range), ms | Reduction |
| --------------- | ------------------------- | ------------------------ | --------- |
| Page 1, 50 rows | 514.00 (445.70–1125.54)   | 101.93 (91.23–161.31)    | 80.2%     |
| Page 2, 10 rows | 572.20 (425.56–855.29)    | 105.40 (82.97–533.90)    | 81.6%     |

- Full registry enumerations per page: **2 → 1**.
- Maximum concurrent record handles: **1 → 16**.
- Before: up to 5,000 registry opens/page. Some final scans hit their existing
  deadline (4,076–5,000 page-1 opens; 3,432–5,000 page-2 opens).
- After: exactly **2,550 / 2,510** opens, including selective final verification;
  every opened handle closed. Outstanding budget-raced operations were drained
  before starting the next request, not overlapped or counted in another request.

The copier read only runtime identity JSON with no-follow/size/ownership checks,
then wrote an explicit public-identity-field allowlist. It never wrote/logged
original token fields, capabilities, environments, socket paths or task text;
process identity tokens were replaced with a fixed redaction. Sanitized JSON
totaled 1,162,012 bytes, smaller than the report's broader registry copy. No real
state was modified. No deployed daemon, ports 6767/16767, real Pi/worker socket,
backend process or default tmux server was accessed. The copied state was deleted
after measurement. Aggregate evidence and scripts remain in
`/tmp/work-latency-97/` on the measurement host.

## Client behavior evidence

The compiled integration test uses the real client-pinned TanStack QueryClient /
QueryObserver, with a reduced host/native renderer and a deliberately unresolved
page-2 promise. Opening/focusing a Pi chat starts status, then Jobs and Agents;
opening Agents renders the cached first row and “Loading more agents…” before
page 2 resolves, then merges page 2. Unfinished root inventories remain explicitly
partial. Jobs renders cached rows while a fresh status promise remains unresolved.
Returning to the chat within the five-second stale window does not refetch.

The hidden declarative composer contribution is mounted by Paseo's shared
`panels/agent-tracks.tsx` for desktop and compact layouts and returns `null`; it
adds no visible UI and no polling. Existing Work observers retain their intervals.
No new live browser measurements were taken: the deployed UI was out of scope.
The report's earlier browser observations (1.299 s serial page-2 wait, warm
switches around 30 ms) motivate these behavioral changes, but are **not claimed
as measured after-fix speedups**.
