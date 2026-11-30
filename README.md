# SQLite join optimization investigation

Jashandeep Singh Bedi · Advanced Database Management Systems · November 2026

This project follows SQLite 3.54.1's N3 join-order search from C structures and
GDB stops to captured decisions and an offline visualization. It reuses TPC-H
SF1 and never changes the baseline database during evidence capture.

## Review the project

- Download [the offline viewer](viewer/index.html) using GitHub's **Download
  raw file** button, or open the file from a local checkout. Open it in a
  browser and select **Compare optimizers** to compare the three-table
  search, or **Run demo** for the walkthrough. The viewer includes the
  recorded evidence and runs offline.
- Read the [connected-prefix results](experiments/connected-prefix/README.md)
  for the three workloads, the limits of the heuristic, and the reproduction
  commands. In the three-table trace, pruning removes `05` and both builds
  choose `046`. Q8 takes less time to prepare with the same chosen plan. The
  selective-dimensions counterexample takes longer to execute under pruning.
- Use the [demo guide](docs/connected-prefix-demo.md) to replay the traces
  and find the GDB output. The [search data](experiments/connected-prefix/results/search.json),
  [timing samples](experiments/connected-prefix/results/timing.csv), and
  [verification record](experiments/connected-prefix/results/verification.md)
  are available in the repository.

## Explore the recorded search

1. Open **[viewer/index.html](viewer/index.html)** directly in a browser and
   press **Run demo** for the one-minute presentation. The five chapters cover
   the join graph, the original search, the pruning rule, Q8 and the tradeoff.
   Replay needs only a browser.
2. In **Trace explorer**, open **3 tables · region chain** at **2 / 3 tables**
   in **Expand this round**.
   The laptop layout keeps the graph and chosen plan beside the join search
   and selected path. Use **Logged decisions**, **Access codes**, or
   **SQL & plan** when you need to inspect more evidence.
   **Retained partial paths** opens on **This round**. Switch to **History**
   to trace the selected lineage and browse with **Earlier rounds** and **Later rounds**.
   Use **Full screen**
   in the join search header to enlarge the search and path inspector for a demo.
   Follow each surviving starting path to its two next-table orders. Select
   `02`, `04` and `03` under `r → n` to compare a replacement, a retained
   index search and a lookup that needs customer first. Read the **Access code legend**
   for the meaning of each digit.
   **Start walkthrough** guides you across the three rounds. **Replay decisions**
   plays or steps through the logged candidates for the selected starting paths
   in trace order.
3. Follow **[docs/study_guide.md](docs/study_guide.md)**, then run the debugger
   walkthrough yourself. Saved machine captures establish facts; they do not
   establish your personal understanding.
4. The original investigation write-up and its source are under
   [output/report](output/report) and [docs/report.md](docs/report.md).

## What was observed

The three-table query chooses `r → n → c`. The update from `02` to `04`
changes the nation access method, while preserving the same table order.
The trace estimates change from cost 67 to 56 and output 49 to 26, all in
SQLite's LogEst representation.

| Q8 setting | GDB mxChoice | New | Update | Skip |
| --- | ---: | ---: | ---: | ---: |
| Default | 18 | 199 | 154 | 470 |
| Star heuristic disabled | 12 | 161 | 96 | 333 |

Both choose `part → lineitem → orders → customer → n1 → region → supplier → n2`.
Counts cover logged path decisions across both user-query solver passes.
They are not every possible plan, timings, or unique-plan counts. The switch
changes both costs and search breadth, so it does not isolate the effect of N.

## Reproduce the evidence

Run commands from this directory. Python 3.10 or later is sufficient for the
capture and parser; they use only the standard library.

```bash
python3 scripts/capture_traces.py
python3 -m unittest discover -s tests -v
python3 scripts/capture_debugger.py
```

The first command captures five independent read-only runs, checks the
database's SHA-256 before and after, validates paths and EQP order, and rebuilds
`viewer/index.html` with the original evidence. Run
`python3 scripts/run_connected_prefix.py viewer` afterward to restore the
combined viewer. Capture prepares schema/statistics before enabling tracing,
avoiding initialization-query noise. The second command includes fresh
captures and rejection tests for corrupt evidence. GDB needs local permission
to trace a child process; a restricted agent sandbox may block `ptrace`.
Do not change system-wide ptrace settings for this project.

Inputs are `build/sqlite-debug/sqlite3d`, `data/tpch-sf1/tpch.db`, and the
dataset summary. The capture includes the local TPC-H provenance log when
present. The checked-in [baseline manifest](evidence/manifest.json) records
the original data provenance. The trace dialect is pinned to **SQLite 3.54.1**.

To inspect an existing capture without opening the viewer:

```bash
python3 -m json.tool evidence/debugger/observations.json
./build/sqlite-debug/sqlite3d -readonly data/tpch-sf1/tpch.db \
  '.read evidence/join3.commands.txt'
```

`--output /tmp/sqlite-evidence --viewer /tmp/sqlite-viewer.html` can be passed
to the capture script to regenerate a separate evidence copy. `--sqlite`,
`--database`, and `--timeout` are also available. The declared schemas and graph
are specific to this project's TPC-H inputs, rather than arbitrary SQL.

## Build and data setup

The original SQLite source, compiled debug build and downloads are already in
this repository. For a new debug build, from a fresh build directory:

```bash
../../src/sqlite-src-3540100/configure --debug --disable-amalgamation 'CFLAGS=-O0 -g3'
make sqlite3d
```

Run `./sqlite3d --version` and check the build enables `SQLITE_DEBUG`,
`SQLITE_ENABLE_WHERETRACE`, and `SQLITE_ENABLE_SELECTTRACE`.
On a fresh checkout, run `bash scripts/prepare_tpch.sh` from the repository
root to generate and load TPC-H SF1. This creates the ignored
`data/tpch-sf1/tpch.db` and its dataset summary. The loader uses the original
debug shell at `build/sqlite-debug/sqlite3d`, with the rebuild instructions
above if needed on a different platform. The synthetic fixture is created
automatically by `run_connected_prefix.py`.
See `evidence/manifest.json` for exact binary/source hashes, version, index
definitions, compilation options, data provenance, and the existing validation
qualification. No TPC-H performance/compliance claim is made.

## Original write-up and browser verification

Core capture and replay need no third-party Python or JavaScript packages.
Report generation additionally uses `python-docx` and Pillow:

```bash
python3 scripts/build_report.py
```

This writes the populated Markdown and editable Word report. PDF production
and page images were produced with the Codex Documents skill's bundled
`render_docx.py --emit_pdf`, using its bundled LibreOffice and Poppler.
Outside Codex, export the DOCX to PDF from Word or LibreOffice and review it.
To regenerate the figure taken from the UI, use the optional Playwright test
first; its `playwright` package and local Chrome are development tools only.

```bash
node tests/viewer_smoke.cjs
```

Set `CHROME_PATH` when Chrome is elsewhere, and make Playwright available to
Node through your development environment. The browser check exercises all
runs, solver passes and rounds, evidence selection, import errors, a mobile
viewport, and zero HTTP requests. It saves report figures under `output/figures`.

## Connected-prefix experiment

The optional join-search policy prunes a new table when its direct equality
neighbors have no overlap with the current prefix. The three-table trace
shows `05` rejected and `046` still chosen. The experiment also measures
full SF1 Q8 and a synthetic workload where pruning makes the plan worse.
See the [experiment report](experiments/connected-prefix/README.md) and
[five-to-eight-minute live demo](docs/connected-prefix-demo.md).

Use **Inspect this evidence** in the presentation to open the corresponding
recorded trace. The [region comparison](viewer/index.html#run=join3-modified&depth=2)
links directly to generation two. Use **Optimizer configuration** there to
switch between the two captures.

```bash
bash scripts/build_connected_prefix.sh baseline trace
bash scripts/build_connected_prefix.sh modified trace
python3 scripts/run_connected_prefix.py traces
python3 -m unittest discover -s tests -v

bash scripts/build_connected_prefix.sh baseline timing
bash scripts/build_connected_prefix.sh modified timing
python3 scripts/run_connected_prefix.py timing
python3 scripts/run_connected_prefix.py viewer
python3 scripts/plot_connected_prefix.py
```

The two trace shells are `build/connected-prefix/baseline-trace/sqlite3d`
and `build/connected-prefix/modified-trace/sqlite3d`. To run either directly,
replace `modified` with `baseline` in the command and the replay file name.

```bash
build/connected-prefix/modified-trace/sqlite3d -readonly data/tpch-sf1/tpch.db \
  '.read experiments/connected-prefix/traces/join3-modified.commands.txt'
```

Both configurations build from the pinned source with separate build
directories. Only the modified configuration defines
`SQLITE_EXPERIMENT_CONNECTED_PREFIX`. The timing command statically links
separate benchmark executables, measures preparation and execution separately,
and writes individual trials and summaries to
[experiment results](experiments/connected-prefix/results).

## Deliverables and evidence

- `viewer/`: HTML template, round expansion code, and generated offline viewer.
- `evidence/`: raw logs, replayable shell commands, parsed JSON, provenance,
  and actual GDB captures. Include this directory in version control; the
  older `logs/` is ignored.
- `docs/`: report source, learning exercises, data contract, and demo script.
- `sql/learning/`: two-, three-, and four-table examples.
- `output/report/`: Word/PDF report and populated Markdown.
- `tests/`: parser, fresh-capture, and optional browser checks.

The original study's debug binary, traces and report remain available.
The optional connected-prefix changes follow the pinned SQLite source tree's
`AGENTS.md`. Both configurations use the existing SQLite public APIs.

## Research references

- [SQLite NGQP](https://sqlite.org/queryplanner-ng.html)
- [SQLite EXPLAIN QUERY PLAN](https://sqlite.org/eqp.html)
- [SQLite optimizer overview](https://sqlite.org/optoverview.html)
- Selinger et al., [Access Path Selection in a Relational Database Management System](https://web.eecs.umich.edu/~michjc/eecs584/Papers/selinger_1979.pdf), 1979.
- Graefe, [The Cascades Framework for Query Optimization](https://15799.courses.cs.cmu.edu/spring2025/papers/05-cascades/graefe-ieee1995.pdf), 1995.

The original assignment and supplied progress notes informed scope. The
implementation, explanations and report were prepared with AI assistance;
personal study and live rehearsal remain the student's responsibility.
