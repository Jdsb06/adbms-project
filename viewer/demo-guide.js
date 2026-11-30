const optimizerStages = [
  {
    postgres: {
      title: "Build paths for each base relation",
      candidates: [["{r}", "Region access paths"], ["{n}", "Nation access paths"], ["{c}", "Customer access paths"]],
      detail: "Scan alternatives can differ in estimated cost and output order.",
    },
    calcite: {
      title: "Register relational expressions",
      candidates: [["Filter(Scan(r))", "Region with its filter"], ["Scan(n)", "Nation"], ["Scan(c)", "Customer"]],
      detail: "Implementation rules can provide physical operators for the chosen execution convention.",
    },
  },
  {
    postgres: {
      title: "Build join relations by table set",
      candidates: [["{r,n}", "Paths for region ⋈ nation"], ["{n,c}", "Paths for nation ⋈ customer"]],
      detail: "For this chain, start with pairs that have a join clause. Within each set, compare feasible nested-loop, hash and merge paths.",
    },
    calcite: {
      title: "Discover alternatives by rule",
      candidates: [["r ⋈ n", "Initial subtree"], ["n ⋈ c", "Possible after reassociation"]],
      detail: "A configured join rule can regroup (r ⋈ n) ⋈ c into r ⋈ (n ⋈ c), preserving the join predicates.",
    },
  },
  {
    postgres: {
      title: "Compare paths for {r,n,c}",
      candidates: [["{r,n} ⋈ {c}", "Join region and nation first"], ["{r} ⋈ {n,c}", "Join nation and customer first"]],
      detail: "Both trees compete within one join relation. For larger queries, standard search can also join two multi-table inputs.",
    },
    calcite: {
      title: "Store equivalent trees in a RelSet",
      candidates: [["(r ⋈ n) ⋈ c", "One equivalent expression"], ["r ⋈ (n ⋈ c)", "Another equivalent expression"]],
      detail: "A RelSubset tracks the best cost for a combination of traits such as execution convention and sort order.",
    },
  },
];
let optimizerDepth = 2;

function optimizerLane(name, source, stage) {
  const lane = dom("section", {class: "guide-lane"});
  lane.append(dom("h2", {}, name), dom("p", {class: "guide-source"}, source),
    dom("h3", {}, stage.title));
  const list = dom("ul", {class: "guide-candidates"});
  for (const [code, label, highlight] of stage.candidates) {
    const row = dom("li", highlight ? {class: highlight} : {});
    row.append(dom("code", {}, code), dom("span", {}, label));
    list.append(row);
  }
  lane.append(list, dom("p", {class: "guide-detail"}, stage.detail));
  return lane;
}

function sqliteComparisonRun() {
  const [original, modified] = recordedPair("join3");
  $("compare-build-field").hidden = !original || !modified;
  if (original && modified) return $("compare-build").value === "modified" ? modified : original;
  return original || modified || bundle.runs.find(run => run.id === "join3");
}

function sqliteOptimizerStage(run) {
  const pass = run && recordedBlock(run).passes[0];
  const round = pass?.rounds[optimizerDepth - 1];
  if (!round) {
    return {
      title: "Extend nested-loop prefixes",
      candidates: [],
      detail: "N3 extends a bounded set of partial access paths at each round.",
    };
  }
  const format = (row, suffix, highlight) => [
    row.path, labels(row.path, pass).join(" → ") + suffix, highlight,
  ];
  const candidates = round.retained.map(row => format(row, " · Cost " + row.cost,
    row.path === "05" ? "guide-kept" : ""));
  if (optimizerDepth === 1) {
    return {
      title: "Start with one access loop",
      candidates,
      detail: "Each retained loop can start without another table’s key. N3 extends a bounded set of partial paths at each round.",
    };
  }
  if (optimizerDepth === 2) {
    const prune = round.events.find(row => row.kind === "DisconnectedPrune" && row.path === "05");
    if (prune) candidates.push(format(prune, " · Pruned before costing", "guide-pruned"));
    return {
      title: "Retain partial paths in the N3 frontier",
      candidates,
      detail: prune
        ? "The experimental rule rejects 05 because customer has no join predicate to region."
        : round.retained.some(row => row.path === "05")
          ? "SQLite can retain 05 because the customer index scan needs no nation key, even though region and customer share no join predicate."
          : "Loop prerequisites and estimated costs determine which partial paths survive.",
    };
  }
  const [original, experiment] = recordedPair("join3");
  const samePath = original && experiment &&
    recordedBlock(original).solution.path === recordedBlock(experiment).solution.path;
  return {
    title: "Choose one nested-loop order",
    candidates,
    detail: (samePath ? "Both SQLite builds choose the same order. " : "") +
      (run.experiment
        ? "SQLite scans region, looks up nation by region key, then looks up customer by nation key."
        : "The selected order drives the access methods in EXPLAIN QUERY PLAN."),
  };
}

function renderOptimizerComparison() {
  const run = sqliteComparisonRun();
  const stage = optimizerStages[optimizerDepth - 1];
  $("compare-lanes").replaceChildren(
    optimizerLane("SQLite", run ? "N3 · Recorded trace · Costs in LogEst" : "N3", sqliteOptimizerStage(run)),
    optimizerLane("PostgreSQL", "Standard dynamic programming · Illustration", stage.postgres),
    optimizerLane("Apache Calcite", "VolcanoPlanner · Illustration", stage.calcite),
  );
  for (const button of $("compare-stages").children) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.depth) === optimizerDepth));
  }
  const sql = typeof run?.sql === "string" ? run.sql.trim() : "";
  $("compare-evidence").hidden = !run;
  $("compare-sql").hidden = !sql;
  text($("compare-sql-text"), sql);
}

const traceHighlight = /^(PrefixSearch|New +05 cost|DisconnectedPrune 05 |Update 04 |PrefixCounts depth=2 | +046 cost)|SCAN r|SEARCH [nc]/;
const traceFilter = "rg '" + traceHighlight.source + "'";

function demoCommand(...lines) {
  return ["(", "  set -euo pipefail",
    "  if [[ ! -f scripts/build_connected_prefix.sh ]]; then",
    "    echo 'Run this command from the repository root.' >&2",
    "    exit 1",
    "  fi",
    ...lines.map(line => "  " + line), ")"].join("\n");
}

function compareTraceCommand(query, filter) {
  return demoCommand(
    "for config in baseline modified; do",
    '  printf "\\n--- %s ---\\n" "$config"',
    '  "./build/connected-prefix/$config-trace/sqlite3d" -batch -readonly data/tpch-sf1/tpch.db \\',
    '    ".read experiments/connected-prefix/traces/' + query + '-$config.commands.txt" |',
    ...filter.map(line => "    " + line),
    "done",
  );
}

const terminalSteps = {
  setup: {
    label: "Check setup",
    title: "Confirm the debug shells and database",
    note: "Run this before the presentation.",
    command: demoCommand(
      'printf "Project directory: %s\\n" "$PWD"',
      "command -v rg awk",
      "ls -lh build/connected-prefix/{baseline,modified}-trace/sqlite3d data/tpch-sf1/tpch.db",
      "build/connected-prefix/modified-trace/sqlite3d -version",
    ),
    cue: "Look for both sqlite3d binaries and the TPC-H database. Use Rebuild shells if a binary is missing.",
  },
  trace: {
    label: "Compare traces",
    title: "Watch what happens to path 05",
    note: "Run the same read-only region query through the original and modified debug shells.",
    command: compareTraceCommand("join3", [traceFilter]),
    cue: "Point to New 05 in baseline and DisconnectedPrune 05 in modified. Both end at 046 with cost 157.",
    query: "join3",
    output: run => run.trace.raw_lines.filter(line => traceHighlight.test(line)).join("\n"),
  },
  gdb: {
    label: "Debug in GDB",
    title: "Stop at the SQLite pruning decision",
    note: "The saved GDB script sets conditional breakpoints and prints the relevant variables.",
    command: demoCommand(
      "gdb -nx -q -batch -x experiments/connected-prefix/debugger/join3.gdb \\",
      "  --args ./build/connected-prefix/modified-trace/sqlite3d -batch -readonly \\",
      "  -init evidence/join3.commands.txt data/tpch-sf1/tpch.db < /dev/null |",
      "  rg 'PRUNE|RETAIN|prefix=|exited'",
    ),
    cue: "At PRUNE 05, point to the zero intersection of prefix and neighbor masks. If GDB reports a ptrace restriction, open the saved output.",
    query: "join3",
    saved: $("saved-gdb-excerpt").content.textContent.trim(),
  },
  q8: {
    label: "Plan TPC-H Q8",
    title: "Count planning work on an eight-way join",
    note: "Run EXPLAIN QUERY PLAN and sum the trace counters across both solver passes.",
    command: compareTraceCommand("q8_default", [
      "awk '",
      "  /^PrefixCounts / {",
      "    for (i = 1; i <= NF; i++) {",
      '      split($i, counter, "=")',
      '      if (counter[1] == "costed") costed += counter[2]',
      '      if (counter[1] == "disconnected") pruned += counter[2]',
      "    }",
      "  }",
      "  /^ +[[:alnum:]]+ cost=.*nrow=/ { path = $0 }",
      "  /^---- Solution / { solution = $0 }",
      "  END {",
      '    if (solution == "" || path == "") exit 1',
      '    printf "Cost evaluations: %d\\nConnectivity prunes: %d\\n", costed, pruned',
      '    sub(/^ +/, "", path)',
      "    print path",
      "  }'",
    ]),
    cue: "Compare the cost-evaluation counts and check that both builds still choose the same final path.",
    query: "q8_default",
    output: run => {
      const {counts, solution} = run.experiment.search;
      return ["Cost evaluations: " + counts.costed, "Connectivity prunes: " + counts.disconnected,
        solution.path + " cost=" + solution.cost].join("\n");
    },
  },
  rebuild: {
    label: "Rebuild shells",
    title: "Build both SQLite debug shells",
    note: "Use this before the presentation if a debug binary is missing or the source has changed.",
    command: demoCommand(
      "bash scripts/build_connected_prefix.sh baseline trace",
      "bash scripts/build_connected_prefix.sh modified trace",
    ),
    cue: "When both builds finish, return to Check setup.",
  },
};
let terminalStep = "trace";

function renderTerminalStep(resetOutput = false) {
  const step = terminalSteps[terminalStep];
  text($("terminal-title"), step.title);
  text($("terminal-note"), step.note);
  text($("terminal-command"), step.command);
  text($("terminal-cue"), step.cue);
  text($("terminal-copy-status"), "");
  const runs = step.query ? recordedPair(step.query) : [];
  const saved = step.saved ?? (step.output && runs.length && runs.every(Boolean)
    ? runs.map((run, i) => "--- " + ["baseline", "modified"][i] + " ---\n" + step.output(run)).join("\n\n")
    : "");
  text($("terminal-output-text"), saved);
  $("terminal-output").hidden = !saved;
  if (resetOutput) $("terminal-output").open = false;
  $("terminal-actions").hidden = !runs[1];
  for (const button of $("terminal-steps").children) {
    button.setAttribute("aria-pressed", String(button.dataset.step === terminalStep));
  }
}

function selectTerminalStep(step) {
  terminalStep = step;
  renderTerminalStep(true);
}

async function copyTerminalCommand() {
  const code = $("terminal-command");
  const command = code.textContent;
  try {
    await navigator.clipboard.writeText(command);
  } catch {
    if (command !== code.textContent) return;
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(code);
    selection.removeAllRanges();
    selection.addRange(range);
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      // Leave the command selected for a keyboard copy.
    }
    if (!copied) {
      text($("terminal-copy-status"), "Command selected. Press Ctrl+C to copy it.");
      return;
    }
    selection.removeAllRanges();
  }
  if (command === code.textContent) {
    text($("terminal-copy-status"), "Copied. Paste into Bash and press Enter.");
  }
}

function inspectGuideRun(run, depth) {
  if (!run) return;
  openRecordedRun(bundle.runs.indexOf(run), depth);
  $("run").focus();
}

$("show-compare").addEventListener("click", () => setViewerMode("compare"));
$("show-terminal").addEventListener("click", () => setViewerMode("terminal"));
for (const button of $("compare-stages").children) {
  button.addEventListener("click", () => {
    optimizerDepth = Number(button.dataset.depth);
    renderOptimizerComparison();
  });
}
$("compare-build").addEventListener("change", renderOptimizerComparison);
$("compare-evidence").addEventListener("click", () => inspectGuideRun(sqliteComparisonRun(), optimizerDepth));
$("compare-terminal").addEventListener("click", () => {
  selectTerminalStep("trace");
  setViewerMode("terminal");
  $("copy-terminal").focus();
});
$("terminal-steps").replaceChildren(...Object.entries(terminalSteps).map(([key, step]) => {
  const button = dom("button", {type: "button", "data-step": key, "aria-pressed": "false"}, step.label);
  button.addEventListener("click", () => selectTerminalStep(key));
  return button;
}));
$("copy-terminal").addEventListener("click", copyTerminalCommand);
$("terminal-evidence").addEventListener("click", () => {
  const [, modified] = recordedPair(terminalSteps[terminalStep].query);
  inspectGuideRun(modified, 2);
});
