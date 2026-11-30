# SQLite N3 join search and connected-prefix pruning

Jashandeep Singh Bedi · Advanced Topics in Databases · IIIT Bangalore · November 2026

This project traces how SQLite 3.54.1 chooses join order and access methods, then tests an experimental rule that keeps partial join plans connected. It follows the search from the SQLite C source and GDB breakpoints to an offline viewer, with paired measurements of planner work, statement preparation, and execution.

**[Read the final course report (PDF)](output/report/final-project-report.pdf)**

## Start here

1. Open [the offline viewer](viewer/index.html). On GitHub, use **Download raw file**, save it as `index.html`, and open it in a browser. The recorded evidence is embedded in the file. For **Live terminal**, use a local checkout and run the setup below.
2. Select **Run demo** for the one-minute walkthrough. For the worked example, choose **Trace explorer**, open **3 tables · region chain** at **2 / 3 tables**, and select path `05`. Switch **Build** from **Original SQLite** to **Modified SQLite** to see the recorded connectivity prune. The **Selected path** panel shows the original trace line, and **Retained partial paths** shows which paths survived the round.
3. Use [the live demo guide](docs/connected-prefix-demo.md) for the terminal replay, GDB walkthrough, Q8, and the counterexample. The viewer's **Compare optimizers** page presents the recorded SQLite search alongside conceptual illustrations of PostgreSQL and Apache Calcite.

![SQLite Trace Explorer at depth two, with path 05 highlighted as a connectivity prune and the raw trace visible](output/figures/section-4/02-modified-prune-05.png)

## What the experiment found

Values are **original → modified**. Preparation and execution times are medians per statement. A **cost evaluation** is a candidate extension that reached the solver's costing step. The Q8 count includes both solver passes.

| Workload | Cost evaluations | Median preparation | Median execution | Selected path |
| --- | ---: | ---: | ---: | --- |
| [Three-table region chain](sql/learning/03_region_nation_customer.sql) | 20 → 15 | 3.632 → 3.549 µs | 1.339 → 1.343 ms | `046` in both |
| [TPC-H Q8 at SF1](sql/tpch/q8.sql) | 823 → 244 | 31.463 → 22.430 µs | 152.695 → 152.834 ms | `08beio3m` in both |
| [Selective dimensions](experiments/connected-prefix/benchmarks/fact_dimensions.sql) | 21 → 15 | 4.282 → 4.438 µs | 3.987 → 40.259 µs | `075` → `048` |

- **Region chain.** The original planner retained `05`, a region scan followed by a customer covering-index scan. The scan needs no earlier key, so it can follow `region` even though the query connects `region` and `customer` through `nation`. The modified build pruned `05` before costing and still selected `region → nation → customer`. [Original trace](experiments/connected-prefix/traces/join3-baseline.trace.txt), [modified trace](experiments/connected-prefix/traces/join3-modified.trace.txt), [GDB capture](experiments/connected-prefix/debugger/join3.txt)
- **Q8.** Both builds used a retention capacity of 18 and returned the same two rows with the same plan. Cost evaluations fell 70.4%, and median preparation fell 28.7%. The execution medians stayed near 153 ms. [Q8 results and solver passes](experiments/connected-prefix/README.md#full-tpc-h-q8-at-sf1)
- **Selective dimensions.** The original plan obtained one row from each dimension and used both keys to search `fact_ab(a_id, b_id)`. Pruning removed that prefix, leaving the modified build to search using `a_id` and apply the `b_id` condition later. Both returned `(4, 176)` for `(count, sum)`. Median execution took about 10.1× as long with pruning. [Counterexample](experiments/connected-prefix/README.md#counterexample-with-selective-dimensions)

[Full experiment and timing quartiles](experiments/connected-prefix/README.md) · [Comparison plot](experiments/connected-prefix/plots/comparison.png) · [Raw timing CSV](experiments/connected-prefix/results/timing.csv) · [Search JSON](experiments/connected-prefix/results/search.json)

## How the search and viewer work

- SQLite's `whereLoopAddAll()` generates candidate access methods. A `WhereLoop` describes one method for a table reference, including its prerequisites. A `WherePath` records the access methods and table references chosen so far. `wherePathSolver()` extends retained paths one table reference at a time and carries up to `N` alternatives to the next round. In the region chain, `04` replaces `02` by changing how SQLite accesses `nation` while keeping the same table order. [Planner source](src/sqlite-src-3540100/src/where.c), [planner structures](src/sqlite-src-3540100/src/whereInt.h)
- The experimental build uses `wherePrefixGraph()` to make a graph from supported column equalities. After the existing eligibility checks and before costing, the solver uses a bitmask intersection to check whether the new table connects to any table in the current path. Unsupported query shapes use the original search. If a restricted round retains no path, that solver pass retries with pruning disabled. [Implementation and scope](experiments/connected-prefix/README.md#implementation)
- `capture_traces.py` runs read-only `EXPLAIN QUERY PLAN` with optimizer tracing enabled. `planner_trace.py` preserves decision events, round-end survivors, and links back to raw trace lines. `run_connected_prefix.py` pairs the builds and embeds the parsed evidence in `viewer/index.html`. Selecting a path in the viewer lets you check it against SQLite's output. [Capture script](scripts/capture_traces.py), [parser](scripts/planner_trace.py), [data format](docs/data-format.md)

The original study also compared Q8 with SQLite's star-query heuristic enabled and disabled. That comparison changed both the cost adjustments and retention capacity (18 versus 12). Both settings chose the same final path on this dataset. [Original Q8 captures](evidence/)

## Reproduce the experiments

The live commands were verified on Linux x86-64. Run them from the repository root using Bash, Python 3.10 or later, a C compiler, `make`, and `unzip`. The setup uses the repository's Linux x86-64 debug shell to import TPC-H SF1 into `data/tpch-sf1/tpch.db`, create the project indexes, and run `ANALYZE`. Allow several minutes and a few gigabytes of free space. The experiment runner creates the synthetic database automatically.

### Replay the three-table decision

```bash
bash scripts/prepare_tpch.sh
bash scripts/build_connected_prefix.sh baseline trace
bash scripts/build_connected_prefix.sh modified trace

for config in baseline modified; do
  printf '\n%s\n' "$config"
  build/connected-prefix/"$config"-trace/sqlite3d \
    -readonly data/tpch-sf1/tpch.db \
    ".read experiments/connected-prefix/traces/join3-$config.commands.txt" |
    grep -E 'New +05 cost|DisconnectedPrune 05|^ +046 cost=157'
done
```

Expect `New 05` in the original build, `DisconnectedPrune 05` in the modified build, and `046 cost=157` in both. The [setup script](scripts/prepare_tpch.sh), [index definitions](sql/tpch/indexes.sql), and [baseline manifest](evidence/manifest.json) document the data and build provenance.

### Rebuild the timing data and viewer

After the setup and trace builds above, run:

```bash
bash scripts/build_connected_prefix.sh baseline timing
bash scripts/build_connected_prefix.sh modified timing

result_dir=$(mktemp -d -t adbms-results.XXXXXX)
python3 scripts/run_connected_prefix.py all --output "$result_dir"
python3 scripts/run_connected_prefix.py viewer \
  --output "$result_dir" --viewer "$result_dir/index.html"
```

The new traces, `search.json`, `timing.csv`, and `timing.json` are saved under `result_dir`. Open its `index.html` to view those runs. To redraw the plot, run `python3 scripts/plot_connected_prefix.py --experiment "$result_dir"` with Matplotlib installed.

The recorded measurements used an Intel Core i3-1315U, GCC 15.2.0, and warm caches with affinity to logical CPU 2. Both timing builds were optimized and ran without planner tracing. Runs alternated build order and collected 28 measured samples per build, query, and phase. A preparation sample averages 300 individually timed `sqlite3_prepare_v3()` calls. Execution times `sqlite3_step()` to completion on an already prepared statement. Result checks run outside the timed intervals. The timing results characterize these three queries on the recorded setup. [Timing harness](experiments/connected-prefix/benchmarks/measure.c), [recorded timing metadata](experiments/connected-prefix/results/timing.json)

## Verify the project

```bash
python3 -m unittest discover -s tests -v
```

The suite covers the parser, fresh captures, join aliases, unsupported join shapes, the three-table prune, Q8, and the selective-dimensions fixture. The [verification record](experiments/connected-prefix/results/verification.md) also records the upstream SQLite `devtest` run and the result comparisons.

The browser smoke test requires Node.js, Playwright, and local Chrome or Chromium. Run `node tests/viewer_smoke.cjs` with Playwright available to Node. Set `CHROME_PATH` if needed and `VIEWER_FIGURE_DIR` to save screenshots outside the repository. It checks presentation playback, the optimizer comparison, terminal commands, evidence inspection, and offline operation. [Browser smoke test](tests/viewer_smoke.cjs)

For source-level debugging, use [the GDB replay steps](docs/connected-prefix-demo.md#300430--stop-in-gdb) or read the [saved GDB capture](experiments/connected-prefix/debugger/join3.txt).

## Project files

| Location | Contents |
| --- | --- |
| [`viewer/`](viewer/) | Offline HTML and the source for the trace explorer and demo |
| [`experiments/connected-prefix/`](experiments/connected-prefix/) | Paired traces, GDB evidence, benchmark fixture, results, and plot |
| [`evidence/`](evidence/) | Original SQLite traces, parsed evidence, and provenance |
| [`sql/`](sql/) | Learning queries, TPC-H schema, indexes, and Q8 |
| [`scripts/`](scripts/) | Build, data setup, capture, timing, and viewer generation |
| [`docs/`](docs/) | Demo instructions, study guide, data format, and original report source |
| [`output/report/`](output/report/) | Final course report and original investigation write-up |
| [`tests/`](tests/) | Python and browser checks |

## References and attribution

- [SQLite Next-Generation Query Planner](https://sqlite.org/queryplanner-ng.html)
- [SQLite EXPLAIN QUERY PLAN](https://sqlite.org/eqp.html)
- [SQLite Query Optimizer Overview](https://sqlite.org/optoverview.html)
- [TPC-H Standard Specification Revision 3.0.1](https://www.tpc.org/TPC_Documents_Current_Versions/pdf/TPC-H_v3.0.1.pdf)
- Selinger et al., [Access Path Selection in a Relational Database Management System](https://web.eecs.umich.edu/~michjc/eecs584/Papers/selinger_1979.pdf), 1979.
- Graefe, [The Cascades Framework for Query Optimization](https://15799.courses.cs.cmu.edu/spring2025/papers/05-cascades/graefe-ieee1995.pdf), 1995.

The course assignment and progress notes guided the investigation. AI assistance was used for the implementation, explanations, and original write-up.
