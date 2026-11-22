# Connected prefixes in SQLite's N3 join search

## The experiment

The region query joins `region (r) — nation (n) — customer (c)`. The original
SQLite solver retains `05` at depth two. Loop `0` scans the filtered region
and loop `5` scans the customer nation-key index. The customer scan needs no
previous table, so it can follow region even though their rows have no direct
join predicate. That prefix pairs region rows with customer rows before nation
can enforce the two equalities. SQLite may generate such an intermediate while
optimizing an ordinary inner join. Explicit SQL `CROSS JOIN` has its own
loop-order constraint and bypasses this experiment.

SQLite first builds a list of `WhereLoop` access methods. Each loop names one
FROM reference through `iTab` and `maskSelf`, records the earlier references
it needs in `prereq`, and estimates setup cost, run cost, and rows. A
`WherePath` stores the ordered array of chosen loops, their combined
`maskLoop`, estimated rows, accumulated cost, and information about output
ordering. The solver extends paths from the previous generation. First it
checks that all prerequisites are present and the table is new to the path.
It also screens out automatic indexes when the prefix would use them too
few times.

For each remaining candidate, SQLite adds the prefix row estimate to the new
loop's run-cost and output-row estimates in LogEst units. It combines actual
additions of costs with `sqlite3LogEstAdd()` and can include sort cost in the
ordering pass. N3 compares candidates covering the same tables with compatible
ordering. It uses cost, row estimates, unsorted cost and an index tie-breaker
for replacements. Distinct subsets compete for the bounded frontier. The last
generation has one full-table-set winner. In the region query, `04` improves on
`02` by searching nation through its region-key index, and `046` wins by
extending `04` with an indexed customer lookup.

## Implementation

- [where.c](../../src/sqlite-src-3540100/src/where.c) builds an undirected
  graph in `wherePrefixGraph()` under `SQLITE_EXPERIMENT_CONNECTED_PREFIX`.
  It reads analyzed base `WhereClause` terms, ignores `TERM_VIRTUAL` terms,
  and requires a two-reference `prereqAll` mask and a direct `TK_EQ` between
  two resolved `TK_COLUMN` operands. Cursor masks establish alias identity,
  including Q8's `n1` and `n2`. Constant and single-table filters supply no
  edges. Access-method `prereq` remains an independent legality condition.
- The graph must connect the entire FROM list. The check in `wherePathSolver()`
  runs after the original early checks and before costing. At depth one the
  experiment permits every otherwise legal first loop. Later it requires
  `aNeighbor[pWLoop->iTab] & pFrom->maskLoop` to be nonzero. A connection to
  any previously chosen table is sufficient.
- The graph builder declines unsupported SELECT and source shapes, including
  explicit CROSS, outer, NATURAL and USING joins, remaining FROM subqueries
  and virtual tables, correlated references and subquery expressions, LIMIT,
  and unsupported multi-table predicates. A normal Q8 flattening leaves an
  eligible eight-reference inner join. [select.c](../../src/sqlite-src-3540100/src/select.c)
  marks strength-reduced outer joins in a conditional
  [SrcItem flag](../../src/sqlite-src-3540100/src/sqliteInt.h) so those also
  bypass pruning.
- If an eligible search empties its frontier, the solver resets that attempt
  and retries the pass unrestricted using the existing access methods, cost
  weights and capacity. This guard covers interactions between bounded
  retention and access-method prerequisites. None of the captured workloads
  needed the retry.
- `SQLITE_EXPERIMENT_PREFIX_TRACE` and trace bit `0x20000000` enable
  per-round counters and `DisconnectedPrune` records. Each record includes
  the access-code path, generation, prefix mask, candidate mask, neighbor
  mask and reason inside its solver pass. Existing New, Update and Skip
  records cover only candidates that reached costing.

The build-time policy is deliberately experimental. SQL predicates and
SQLite's loop generators, cost model, star heuristic, and frontier capacity
are reused. A connected prefix can still be expensive. A disconnected
prefix can be a good search choice when its components are highly selective.

## Setup and reproduction

Run the commands below from the repository root. The existing debug shell
and original evidence remain available. New executables and libraries land
under the ignored `build/connected-prefix/` directory.

```bash
bash scripts/build_connected_prefix.sh baseline trace
bash scripts/build_connected_prefix.sh modified trace
bash scripts/build_connected_prefix.sh baseline timing
bash scripts/build_connected_prefix.sh modified timing
python3 scripts/run_connected_prefix.py traces
taskset -c 2 python3 scripts/run_connected_prefix.py timing
python3 scripts/run_connected_prefix.py viewer
python3 scripts/plot_connected_prefix.py
python3 -m unittest discover -s tests -v
```

Use an available CPU number or omit `taskset` if affinity is unavailable.
The plot script requires Matplotlib. The traces use two matched debug builds
with `-O0 -g3`. The C benchmark links each matched `-O2 -DNDEBUG` static
SQLite library directly and checks its version and compile options. The
timing builds omit trace telemetry and their EQP details match the
corresponding trace builds. The full Q8 SQL runs against the existing
1,444,302,848-byte SF1 database with the same indexes and ANALYZE statistics
throughout. Its SHA-256 matches the saved baseline manifest and was checked
before and after the new runs. The synthetic database is recreated in a
temporary directory from the [fixture SQL](benchmarks/fact_setup.sql).

Measurements used a Core i3-1315U on Linux, GCC 15.2.0, and CPU affinity 2.
For each query, four groups alternate build order, with two warm-up samples
and seven recorded samples per build in each group. Each prepare sample
averages 300 `sqlite3_prepare_v3()` calls. Each execution sample averages
eight executions for the chain, one for Q8, or 100 for the small fact query.
Execution times step an already prepared statement to completion. Reset,
finalize, output hashing, library loading, schema initialization, and EQP
capture are outside the measured intervals. The execution samples describe
warm runs with each process's default SQLite cache and the shared OS page cache.

## Recorded outcomes

| Workload and metric | Original SQLite | Modified SQLite |
| --- | ---: | ---: |
| Region chain · candidate extensions | 49 | 42 |
| Connectivity prunes | 0 | 2 |
| Cost evaluations | 20 | 15 |
| Retained paths summed over generations | 7 | 6 |
| New / Update / Skip | 7 / 3 / 10 | 6 / 3 / 6 |
| Final access path and cost | `046`, 157 | `046`, 157 |
| Result rows and VDBE steps | 29,952 / 179,763 | 29,952 / 179,763 |
| Q8 SF1 · candidate extensions | 3,575 | 1,900 |
| Connectivity prunes | 0 | 117 |
| Cost evaluations | 823 | 244 |
| Retained paths summed over both passes | 143 | 76 |
| New / Update / Skip | 199 / 154 / 470 | 76 / 64 / 104 |
| Final access path and cost | `08beio3m`, 222 | `08beio3m`, 222 |
| Result rows and VDBE steps | 2 / 531,724 | 2 / 531,724 |
| Fact + dimensions · candidate extensions | 63 | 54 |
| Connectivity prunes | 0 | 2 |
| Cost evaluations | 21 | 15 |
| Retained paths summed over generations | 7 | 6 |
| New / Update / Skip | 7 / 7 / 7 | 6 / 5 / 4 |
| Final access path and cost | `075`, 60 | `048`, 140 |
| Result rows and VDBE steps | 1 / 45 | 1 / 7,984 |

Counts sum the attempts to extend retained prefixes with generated access
methods. Prerequisite, already-visited, automatic-index, connectivity and
costed counts are mutually exclusive outcomes for those attempts. A prune
can shrink the next frontier, so the difference in cost evaluations can
exceed the number of prunes. Costs in the table are SQLite LogEst values.

### Three-table region chain

| Depth | Original SQLite retained paths and costs | Modified SQLite retained paths and costs |
| --- | --- | --- |
| 1 | `0:40`, `2:62`, `5:178` | `0:40`, `2:62`, `5:178` |
| 2 | `04:56`, `26:177`, `05:181` | `04:56`, `26:177` |
| 3 | `046:157` | `046:157` |

The [modified trace](traces/join3-modified.trace.txt) records prunes for
`05` and `50`. For `05`, region's prefix mask is `0x1`, customer's
own bit is `0x4`, and customer's neighbor mask is `0x2` for nation.
The intersection is zero. The [GDB capture](debugger/join3.txt) shows
the branch taken for `05`, where its existing `prereq` is zero, as well as
the replacement of `02` by `04`. Both runs execute a region scan, a
nation search using `idx_nation_regionkey` and a covering customer
search using `idx_customer_nationkey`. The result digests and direct CLI
outputs matched.

### Full TPC-H Q8 at SF1

N stayed at 18 and the star cost adjustment stayed active. The pass without
sort cost pruned 112 extensions and the ordering pass pruned five. Examples
in the first pass include part followed by supplier (`02`) and part followed
by orders (`0a`). Part can connect those tables via lineitem as the search
extends a prefix. The [raw traces](traces) retain every rejected access-code
extension and the [search JSON](results/search.json) records each generation.

| Solver pass | Original paths retained at depths 1–8 | Modified paths retained at depths 1–8 |
| --- | --- | --- |
| Without sort cost | 8, 18, 18, 18, 18, 18, 8, 1 | 8, 7, 7, 7, 6, 5, 3, 1 |
| Ordering considered | 2, 4, 6, 8, 7, 5, 3, 1 | 2, 3, 5, 7, 6, 5, 3, 1 |

Both builds chose `part → lineitem → orders → customer → n1 → region →
supplier → n2` with identical access methods, EQP and estimated cost.
Cost evaluations fell 70.4%. Direct shell output matched byte for byte.

```text
1995|0.034435890406654804
1996|0.041485521293530323
```

### Counterexample with selective dimensions

In the synthetic fixture, each dimension's tag lookup returns one row.
The original planner takes both dimension lookups first, then uses their
keys together to search `fact_ab(a_id, b_id)`. The modified planner prunes
the dimension-only prefix. It searches the fact index using only `a_id`
and applies the second dimension later, with a Bloom filter in the EQP.
The result is `4|176` in both builds, while VDBE steps rise from 45 to 7,984.
This is a case where a very small Cartesian prefix provides two useful
index constraints.

## Preparation and execution

Values are medians with the 25th and 75th percentiles in brackets, based on
28 samples per build and phase. One machine and one warm-cache setup were
measured.

| Query | Phase | Original SQLite | Modified SQLite |
| --- | --- | ---: | ---: |
| Region chain | Prepare, µs | 3.632 [3.608, 3.677] | 3.549 [3.536, 3.577] |
| Region chain | Execute, ms | 1.339 [1.329, 1.347] | 1.343 [1.337, 1.349] |
| Q8 SF1 | Prepare, µs | 31.463 [31.257, 32.037] | 22.430 [22.285, 22.693] |
| Q8 SF1 | Execute, ms | 152.695 [151.665, 156.739] | 152.834 [152.170, 153.783] |
| Fact + dimensions | Prepare, µs | 4.282 [4.222, 4.354] | 4.438 [4.350, 4.570] |
| Fact + dimensions | Execute, µs | 3.987 [3.938, 4.083] | 40.259 [39.858, 40.723] |

Median Q8 preparation fell 28.7%. The execution medians were within 0.1%
and their interquartile intervals overlap. The chain has a small observed
preparation decrease and unchanged VM work. The fact query executes about
10.1× slower under pruning, more than offsetting any reduction in search work.

![Preparation, candidate evaluation, and execution comparison](plots/comparison.png)

See the [raw timing CSV](results/timing.csv) for the individual trials and the
[timing JSON](results/timing.json) for units, variability, result digests,
VM steps, binary hashes, compile options and EQP. Result hashes combine
typed, length-delimited row hashes in a way that tolerates different row
orders and includes repeated rows.

## Verification and limitations

- The 17 Python tests pass, including the six original baseline tests.
  The new suite covers two-table, chain and star joins, Cartesian products,
  explicit CROSS ordering, left/right/full and strength-reduced outer joins,
  self-join aliases, index availability, complex predicates, correlated
  projection, the selective fact fixture, and SF1 Q8 capacity and alias identity.
- The Playwright suite passed the original viewer and the extended offline
  viewer, including replay, recorded prune selection, Q8 capacity, fact
  comparison, narrow viewports, evidence import and zero HTTP requests.
- GDB's initial sandboxed launch failed with `ptrace: Operation not permitted`.
  The approved local child-process run captured both breakpoints and a
  normal exit without changing system ptrace settings.
- SQLite's full `devtest` passed with 0 errors across 979,196 tests with
  the experiment enabled. The initial sandboxed run hit 18 LeakSanitizer
  failures. The [verification record](results/verification.md) has both
  commands and their outcomes.
- The timing comparison covers these workloads and this build. The experiment
  limits graph recognition to straightforward resolved equalities and can
  miss a better plan. Useful extensions include a cost-aware exception for
  highly selective dimensions and a broader corpus with different join
  graphs, statistics, and cache conditions.

See the [live demo](../../docs/connected-prefix-demo.md) for commands,
source landmarks, and expected questions.
