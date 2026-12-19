# SQLite Store performance (Stage 3)

**Recommendation:** keep current open-per-operation behavior by default. Prototype **bounded reuse only for a scoped burst of operations** where fresh opens are a material share of latency. Do not introduce a global `Store` cache or assume a `user_version` check can replace initialization. The benchmark below shows what removing repeated opens/closes can save and where the cost goes, without changing production behavior.

## Reproduce

Run from a source checkout with Node ≥22.13 and built-in SQLite/FTS5. The standalone [benchmark](../bench-storage.mjs) needs no profile, data export, network, or dependencies.

```sh
node bench-storage.mjs --samples 60 --workers 4
node bench-storage.mjs --samples 60 --workers 4 --tmp-root /path/to/existing/local/slow-volume-scratch
```

On Windows use a local path such as `--tmp-root 'D:\scratch'` in PowerShell. `--tmp-root` selects an existing directory (not a database); for a true slow-storage run, put it on a physically slow local volume and identify the device/filesystem when reporting results. Do not use a mapped network drive or a network-mounted directory: WAL expects local shared memory/locking. The default is `os.tmpdir()`. No artificial delay is used. Allow about 500 MiB free for the current fixtures, their phase copies and WAL. The script creates and cleans a randomly named child directory; there is no input database argument, cache eviction, or administrative action. After a forced termination, an orphaned `stm-storage-bench-*` directory can remain; only remove a known benchmark directory after its workers have exited.

### What is timed

- **Fresh empty creation** times the constructor on new file paths (including schema/migrations for an empty DB), not process startup and **not OS-cold I/O**. The populated fixtures have already been seeded, checkpointed and copied before use. **Fresh connection** means new SQLite/Store state, not an empty OS page cache. There is also no cold-cache claim for the alternate-volume command.
- **Small:** 400 archive rows across 10 sessions plus 100 indexed notes, 1,216,512 bytes. **Large:** 100,000 archive rows across 500 sessions plus 5,000 indexed notes, 215,937,024 bytes (~206 MiB); a plausible archive accumulated over six months, not a measured customer percentile. Messages vary from roughly 200 to 2,000 bytes, with two entries per turn. Notes are seeded using `Store.save()`; archive seed rows are bulk inserted into the production schema outside timed operations. Synthetic history has no legacy migrations, suppressions, isolated sessions or reference data. The actor lookup and global-isolation-off constructor options reflect the default shared-session host path.
- Iterations run an `archiveList` by date/role and rotating early page, a `search` returning up to five notes for a rotating term (about 625 candidates per term on the large fixture), and an `archiveTurn` committing a synthetic user + visible assistant pair with unique positions. The archive list intentionally looks at seed dates only; it measures list latency, not display-source retrieval or a deep-offset page. `search` is local FTS, not semantic ranking. `archiveTurn` includes transaction/SQLite lock wait, not the host append-to-final pipeline. No API calls or end-to-end DSH latency are included.
- The script reports per-operation timing and **total** timing. In **fresh** mode each total includes `new Store`, the operation and `close()`; in **reuse** mode it includes the operation only, with first open and last close reported separately. Thus per-operation reuse totals **do not include amortized lifetime costs**. Close can incur a last-connection WAL checkpoint; phase-start process spawning, IPC, fixture copying and the final count check are outside timed operations.
- Each mode gets a checkpointed clone. One process and then four independent Node processes execute the same mixed workload, with a synchronized start and distinct write sessions; the four processes share one phase DB. Overlap after start is workload/OS-scheduler dependent. `Store`'s existing SQLite busy timeout applies; no application retry hides timeouts. Results report errors separately and validate written row counts after all handles/workers close. P50/P95 use the nearest rank over successful samples, pooled across workers, not averages of per-worker percentiles. Read sizes and each write's two inserted rows are checked.
- The **bare metadata probe** alternates with full `Store` open/close on the same seed fixture, both in the parent process after seeding: open a read-only `DatabaseSync`, fetch `PRAGMA user_version`, enumerate `name,type` from `sqlite_schema`, and close. This is not a fully initialized `Store`, safe schema detection, or a direct measure of what skipping DDL would save. It does not test constructor policy checks, migration writes, per-connection registrations, or the read-write open path.

## Measured run

One local run, 2026-12-08, Windows 10.0.26300, Ryzen 7 5800X3D, Node v24.21.0 / SQLite 3.53.4, a local volume (storage class not verified). This is **not measured slow-volume or OS-cold evidence**. Default 60 iterations per process per phase gave 60 or 240 samples for each operation and zero observed operation errors. Every serial phase wrote 120 rows and every four-process phase wrote 480 rows; all counts were verified. Single-run tails are illustrative, not regression thresholds. Mixed phases run in a fixed order (fresh before reused at each process count), and there is no dedicated per-process warmup. Repeat runs and vary order in a follow-up before attributing all differences solely to connection policy.

Per-operation total, **P50/P95 ms** (fresh includes constructor + close; reuse excludes its one-time open and final close):

| Fixture | Processes | Mode | Archive list | FTS search | Archive turn |
|---|---:|---|---:|---:|---:|
| Small | 1 | Fresh | 2.733/4.315 | 3.581/5.269 | 6.472/8.079 |
| Small | 1 | Reuse | 0.101/0.220 | 0.540/1.061 | 0.873/1.277 |
| Small | 4 | Fresh | 1.826/3.540 | 2.759/4.436 | 3.142/55.912 |
| Small | 4 | Reuse | 0.106/0.318 | 0.540/1.211 | 0.855/16.448 |
| Large | 1 | Fresh | 2.795/4.049 | 25.231/26.984 | 7.341/8.609 |
| Large | 1 | Reuse | 0.239/0.490 | 22.415/24.906 | 1.476/2.267 |
| Large | 4 | Fresh | 2.031/3.924 | 29.917/101.507 | 4.256/27.185 |
| Large | 4 | Reuse | 0.286/1.175 | 30.188/78.790 | 2.475/19.413 |

Constructor-only P50/P95: **45.276/55.154 ms** for new empty paths (30 samples); fresh populated fixture constructors **1.955/3.332 ms** small and **2.069/3.272 ms** large at one process (180 each), **1.529/2.697** and **1.649/3.283 ms** at four (720 each). The large serial FTS operation itself was **22.177/24.149 ms** fresh and **22.413/24.904 ms** reused, so opening was not its main cost. The large serial reused connection's final close took **107.010 ms** (one observation); the timing includes any deferred last-connection cleanup. Reuse open/close totals have only one or four observations per phase; any reported percentiles for them are descriptive, not stable.

| Alternating open + close sample | Small P50/P95 ms | Large P50/P95 ms |
|---|---:|---:|
| Full `Store` | 2.254/3.302 | 2.717/3.839 |
| Bare read-only metadata probe | 1.431/2.548 | 1.481/2.100 |

Both arms had 60 observations each. On this local run reopening and reading schema metadata alone already cost about 1.5 ms median; the gap is **not** an estimate of an actual schema fast path because the two arms do different work. Quantiles are not additive or subtractive estimates of component costs.

## What to change next (if needed)

1. **Test scoped reuse first for short, repeated reads or archive bursts**, with a fixed lifetime and deterministic disposal. It removes more than repeated schema work, including reopen, connection-local cache warm-up and per-close overhead. It did not improve every metric: concurrent large FTS median went from 29.917 to 30.188 ms, and concurrent archive writes retained substantial tails. Measure idle/final checkpoints, WAL growth, process exit, and amortized whole-burst cost before drawing a deployment conclusion.
2. **Do not reuse a `Store` across selection/authorization boundaries.** [The constructor](../core.cjs#L48-L55) selects a workspace/session domain; [the host wrapper](../modules/store.mjs#L25-L51) checks current session ownership and, for async operations, rechecks isolation before returning. Any reuse experiment must preserve current policy checks, invalidation on session selection, profile/workspace changes and settings changes, and revocation/storage visibility. In particular, use a fixed verified scope rather than pooling `Store` handles across actor IDs, and test changes from another process during a burst.
3. **Only prototype a schema fast path if fresh-open profiling justifies it.** A schema marker cannot stand in for per-connection pragmas/UDFs, actor selection, per-workspace quarantine, reconciliation, or detecting missing required objects. Preserve migration checks and transactions under simultaneous opens; test new/mixed-version databases, partial upgrades and rollback, plus isolated/shared paths. The [Store constructor](../core.cjs#L50-L83) is the correctness baseline. Run repeated measurements on the target slow volume before choosing between preserving fresh opens with a guarded fast path and adopting scoped reuse.
