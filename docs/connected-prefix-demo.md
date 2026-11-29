# Live demo of connected-prefix pruning

Allow 5–8 minutes. Run the build commands before the demo from the
repository root. The saved traces, timings, GDB output and HTML work
offline.

Open [the offline viewer](../viewer/index.html) and choose **Compare optimizers**
to introduce the region query. Then choose **Live terminal** and use **Copy command**
to run the two traces from any Bash terminal on the project laptop. Each step
includes the output or decision to point out during the demo.

```bash
bash scripts/build_connected_prefix.sh baseline trace
bash scripts/build_connected_prefix.sh modified trace
python3 -m unittest discover -s tests -v
```

## 0:00–1:30 · Show why `05` is legal in SQLite

Open [the offline presentation](../viewer/index.html) and press **Run demo**.
The five chapters play for about a minute. For a live explanation, select
**One rule** and use **Inspect this evidence** to jump to the recorded
`05` rejection. The blue original and teal modified columns label the
comparison. Purple marks the prune, and amber marks the execution tradeoff.

For a manual walkthrough, open [the region comparison](../viewer/index.html#run=join3-baseline&depth=2).
Point to the edges `r — n — c` in **Join graph**. In **Expand this
round**, path `05` is selected automatically. Read the access steps
from left to right. A scan of the customer's index can start without any
nation row, so SQLite can retain the region–customer prefix. The original
trace shows its cost of 181.

Switch **Optimizer configuration** to **Modified SQLite**. The same
path is a purple **Connectivity prune** at depth two. Its inspector
quotes the real trace line and explains the missing predicate. In the
**Retained partial paths** view, depth two now contains `04` and `26`.
The final order and cost still read `r → n → c`, 157.

## 1:30–3:00 · Reproduce both traces

```bash
for config in baseline modified; do
  build/connected-prefix/"$config"-trace/sqlite3d -readonly data/tpch-sf1/tpch.db \
    ".read experiments/connected-prefix/traces/join3-$config.commands.txt" |
    rg 'PrefixSearch|05 cost|DisconnectedPrune|Update 04| 046 cost|SEARCH'
done
```

Point out the source landmarks in [where.c](../src/sqlite-src-3540100/src/where.c).
`wherePrefixGraph()` reads analyzed equality terms and maps cursors to bits.
In `wherePathSolver()`, the original prerequisite and duplicate checks
still run first. The connectivity branch runs before cost evaluation. For
`05`, `0x1 & 0x2` is zero. For `04`, nation has region among its
neighbors, so normal N3 comparison replaces `02` with `04`.

## 3:00–4:30 · Stop in GDB

```bash
gdb -nx -q -batch -x experiments/connected-prefix/debugger/join3.gdb \
  --args ./build/connected-prefix/modified-trace/sqlite3d -batch -readonly \
  -init evidence/join3.commands.txt data/tpch-sf1/tpch.db < /dev/null |
  rg 'PRUNE|RETAIN|prefix=|maskLoop|maskSelf|exited'
```

Show `pFrom->maskLoop=1`, `pWLoop->maskSelf=4`,
`pWLoop->prereq=0`, and customer neighbors `2`. Then show the
`RETAIN 04 replacing 02` breakpoint and costs 56 and 67. If local
GDB cannot trace a child, show the saved [debugger output](../experiments/connected-prefix/debugger/join3.txt).

## 4:30–7:30 · Show Q8 and the counterexample

1. Select **TPC-H Q8 · default · modified**. Open **Details** in **Build
   comparison**. Point to 823 versus 244 cost evaluations,
   117 prunes and capacity 18. Select the second solver pass to show that
   it also used capacity 18. The eight references include nation twice
   as distinct cursors `n1` and `n2`.
   For a closer view, switch to **Retained partial paths** and press **Full screen**.
   Select a path to show its loop order and recorded evidence. **History**
   draws links for that lineage while keeping the earlier survivors available.
2. Compare Q8's 31.46 and 22.43 µs preparation medians. Both execute around
   153 ms with the same final EQP, VM steps and two result rows.
3. Select **Fact table · selective dimensions · modified**. The original
   plan gets one row from each dimension first, then probes both columns of
   the fact index. Forcing a connected prefix removes that option. The
   modified plan's execution rises from 3.99 to 40.26 µs for the same result.
   This workload explains why the policy is experimental.

## Five questions to rehearse

1. **What does a path code mean?** Each character identifies one generated
   access method. `046` is the region scan, nation index search and customer
   index search, in nested-loop order.
2. **Why does `prereq=0` allow `05`?** The customer index scan needs no
   earlier key. Logical joins are a separate question. Customer's only
   neighbor is nation, which the prefix has yet to visit.
3. **Why check every table in the prefix?** Nested loops still have all
   earlier tables available. In a star join, the second leaf can use
   the center even when the first leaf was the immediately preceding loop.
4. **How do you preserve valid SQL?** Unsupported shapes use the original
   search. The existing legality checks stay in place, and an empty
   restricted frontier causes an unrestricted retry within that solver pass.
5. **Does fewer cost evaluations mean a faster query?** It can reduce
   preparation, as on Q8. Execution depends on the chosen access methods.
   Q8's plan and VM work stayed the same, while the fact fixture lost a
   useful two-column lookup and took longer.
