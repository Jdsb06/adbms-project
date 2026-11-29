// Each chapter points to the same recorded run that supplies its graphic.
let demoScenes = [];
let demoIndex = 0;
let demoTimer = null;
let demoStarted = false;
let demoFinished = false;

function recordedPair(query) {
  return ["baseline", "modified"].map(config => bundle.runs[prefixRun(query, config)]);
}

function recordedBlock(run) {
  return run.trace.blocks[0];
}

function recordedOrder(run, path, pass = recordedBlock(run).passes.at(-1)) {
  return labels(path, pass).map(alias => run.graph.nodes.find(node => node.id === alias).table);
}

function sceneJoin(nodes, missing = false) {
  const diagram = dom("div", {class: "scene-join", role: "group",
    "aria-label": nodes.map(node => node.table).join(missing ? " has no direct join to " : " joins to ")});
  for (const node of nodes) {
    if (diagram.childElementCount) {
      diagram.append(dom("div", {class: missing ? "scene-edge missing" : "scene-edge", "aria-hidden": "true"}));
    }
    const tile = dom("div", {class: "scene-node"});
    tile.append(dom("strong", {}, node.table));
    if (node.id) tile.append(dom("code", {}, node.id));
    diagram.append(tile);
  }
  return diagram;
}

function scenePath(path, order, note, tone) {
  const row = dom("div", {class: `scene-path tone-${tone}`});
  row.append(dom("code", {}, path), dom("span", {}, order.join(" → ")), dom("small", {}, note));
  return row;
}

function sceneResult(value, note, tone) {
  const row = dom("div", {class: `scene-result tone-${tone}`});
  row.append(dom("strong", {}, value), dom("span", {}, note));
  return row;
}

function sceneBar(name, count, maximum, tone) {
  const row = dom("div", {class: `scene-bar tone-${tone}`});
  const track = dom("div", {class: "scene-bar-track", "aria-hidden": "true"});
  track.append(dom("span", {class: "scene-bar-fill", style: `width:${100 * count / maximum}%`}));
  row.append(dom("span", {class: "scene-label"}, name), track, dom("strong", {}, count.toLocaleString("en-US")));
  return row;
}

function measuredTimes(original, modified, phase, divisor, unit) {
  const numbers = [original, modified].map(run => run.experiment.timing?.[phase]?.median / divisor);
  return numbers.every(Number.isFinite) ? `${numbers.map(n => n.toFixed(2)).join(" → ")} ${unit}` : null;
}

function regionScenes(original, modified) {
  const base = recordedBlock(original);
  const restricted = recordedBlock(modified);
  const baseRound = base.passes[0].rounds[1];
  const modRound = restricted.passes[0].rounds[1];
  const kept = baseRound?.retained.find(row => row.path === "05");
  const prune = modRound?.events.find(row => row.path === "05" && row.kind === "DisconnectedPrune");
  if (!kept || !prune) return [];
  const pair = recordedOrder(original, kept.path, base.passes[0]);
  return [
    {
      chapter: "Join graph",
      context: "The question · Three-table region query",
      title: "Which tables join directly?",
      explanation: "Region joins to nation, and nation joins to customer. The planner tries different orders for reading those tables before it runs the query.",
      tone: "teal", seconds: 10, run: original, depth: 1,
      graphic(box) {
        box.append(dom("span", {class: "scene-scale"}, "Lines represent equality predicates"),
          sceneJoin(original.graph.nodes),
          dom("p", {class: "scene-caption"}, "Nation connects region to customer. Region and customer have no direct join predicate."));
      },
    },
    {
      chapter: "Original search",
      context: "The observation · Original SQLite",
      title: "SQLite keeps a disconnected pair",
      explanation: "SQLite can scan region and customer before reaching nation. Those two tables have no predicate to match their rows, so the partial plan pairs them before nation can filter the combinations.",
      tone: "blue", seconds: 12, run: original, depth: 2,
      graphic(box) {
        box.append(dom("span", {class: "scene-scale"}, `Partial access path ${kept.path} · Two tables visited`),
          sceneJoin(pair.map(table => ({table})), true),
          sceneResult(`Path ${kept.path} retained`, `Estimated cost ${kept.cost} LogEst`, "original"));
      },
    },
    {
      chapter: "One rule",
      context: "The experiment · Original vs. modified",
      title: "Require a connection to the prefix",
      explanation: "For eligible inner joins, each added table needs an equality predicate to a table already in the partial plan. Customer has no equality to region, so the modified planner rejects 05 before costing it.",
      tone: "purple", seconds: 13, run: modified, depth: 2,
      graphic(box) {
        const grid = dom("div", {class: "scene-grid"});
        for (const [name, run, round, tone] of [
          ["Original SQLite", original, baseRound, "original"],
          ["Modified SQLite", modified, modRound, "modified"],
        ]) {
          const group = dom("div", {class: `scene-group tone-${tone}`});
          group.append(dom("strong", {class: "scene-label"}, name));
          for (const path of round.retained) {
            group.append(scenePath(path.path, recordedOrder(run, path.path, recordedBlock(run).passes[0]),
              "Retained", tone));
          }
          if (run === modified) group.append(scenePath(prune.path, pair, "Pruned before costing", "pruned"));
          grid.append(group);
        }
        const same = base.solution.path === restricted.solution.path && base.solution.cost === restricted.solution.cost;
        box.append(dom("span", {class: "scene-scale"}, "Recorded decisions at depth two"), grid,
          sceneResult(same ? `Same final path ${restricted.solution.path}` : `Modified final path ${restricted.solution.path}`,
            recordedOrder(modified, restricted.solution.path).join(" → "), "modified"));
      },
    },
  ];
}

function q8Scene(original, modified) {
  const before = original.experiment.search.counts.costed;
  const after = modified.experiment.search.counts.costed;
  const samePlan = JSON.stringify(original.trace.eqp) === JSON.stringify(modified.trace.eqp);
  const originalLimit = recordedBlock(original).path_limit;
  const modifiedLimit = recordedBlock(modified).path_limit;
  const capacity = originalLimit === modifiedLimit
    ? `Both builds used a path limit of ${modifiedLimit} per round.`
    : `The path limits per round were ${originalLimit} originally and ${modifiedLimit} after pruning.`;
  const prepares = measuredTimes(original, modified, "prepare_ns", 1e3, "µs");
  const executes = measuredTimes(original, modified, "execute_ns", 1e6, "ms");
  return {
    chapter: "TPC-H Q8",
    context: "The measurement · TPC-H Q8, scale factor 1",
    title: before > after && samePlan ? "Less planning work, same Q8 plan" : "Comparing the Q8 searches",
    explanation: `Q8 joins ${recordedBlock(modified).table_count} table references. ${capacity}` +
      (samePlan ? " Their final execution plans match." : ""),
    tone: "teal", seconds: 13, run: modified, depth: 2,
    graphic(box) {
      const maximum = Math.max(before, after, 1);
      box.append(dom("span", {class: "scene-scale"}, "Candidate cost evaluations across both solver passes"),
        sceneBar("Original", before, maximum, "original"),
        sceneBar("Modified", after, maximum, "modified"));
      if (prepares) box.append(sceneResult(prepares, "Median statement preparation", "modified"));
      if (executes) box.append(sceneResult(executes, "Median execution", "original"));
    },
  };
}

function factScene(original, modified) {
  const runtime = measuredTimes(original, modified, "execute_ns", 1e3, "µs");
  const fasterOriginal = original.experiment.timing?.execute_ns?.median <
    modified.experiment.timing?.execute_ns?.median;
  return {
    chapter: "Tradeoff",
    context: "The limit · Selective fact and dimension query",
    title: fasterOriginal ? "A disconnected prefix can be faster" : "Why the rule has a tradeoff",
    explanation: "The original plan looks up one row from each dimension first. Together, their keys make a two-column lookup into the fact table possible. Pruning forces the planner to visit the fact table earlier.",
    tone: "amber", seconds: 12, run: modified, depth: 2,
    graphic(box) {
      box.append(dom("span", {class: "scene-scale"}, "Chosen loop orders"));
      for (const [name, run, tone] of [
        ["Original", original, "original"], ["Modified", modified, "modified"],
      ]) {
        const path = recordedBlock(run).solution.path;
        const lookup = run.trace.eqp.find(line => line.includes("SEARCH f USING INDEX"))?.match(/\(([^)]+)\)/)?.[1];
        box.append(scenePath(path, recordedOrder(run, path), lookup ? `${name} · Fact lookup on ${lookup}` : name, tone));
      }
      if (runtime) box.append(sceneResult(runtime, "Median execution · Original → modified", "tradeoff"));
    },
  };
}

function setupPresentation() {
  stopPresentation();
  renderOptimizerComparison();
  renderTerminalStep();
  const [original, modified] = recordedPair("join3");
  demoScenes = original && modified ? regionScenes(original, modified) : [];
  $("show-presentation").hidden = !demoScenes.length;
  if (!demoScenes.length) return;
  const q8 = recordedPair("q8_default");
  const fact = recordedPair("fact_dimensions");
  if (q8.every(Boolean)) demoScenes.push(q8Scene(...q8));
  if (fact.every(Boolean)) demoScenes.push(factScene(...fact));
  demoIndex = 0;
  demoStarted = demoFinished = false;
  $("presentation-chapters").replaceChildren(...demoScenes.map((scene, i) => {
    const button = dom("button", {type: "button"}, scene.chapter);
    button.addEventListener("click", () => goToChapter(i));
    return button;
  }));
  showChapter();
}

function setViewerMode(mode) {
  if (mode === "presentation" && !demoScenes.length) mode = "explorer";
  if (mode !== "explorer") toggleReplay(false);
  if (mode !== "presentation") stopPresentation();
  for (const [view, panel] of Object.entries({
    presentation: "presentation",
    explorer: "viewer-main",
    compare: "compare",
    terminal: "terminal",
  })) {
    $(panel).hidden = view !== mode;
    $("show-" + view).setAttribute("aria-pressed", String(view === mode));
  }
}

function openRecordedRun(index, depth, pass = 0) {
  setViewerMode("explorer");
  $("event-filter").value = "all";
  $("search-view").value = "expansion";
  state.run = index;
  state.pass = Math.max(0, Math.trunc(pass));
  state.round = Math.max(0, Math.trunc(depth) - 1);
  state.selection = null;
  $("run").value = index;
  updatePasses();
  render();
}

function openViewerLocation() {
  const params = new URLSearchParams(location.hash.slice(1));
  const index = bundle.runs.findIndex(run => run.id === params.get("run"));
  if (index >= 0) {
    openRecordedRun(index, Number(params.get("depth")) || 2, Number(params.get("pass")) || 0);
  } else {
    const view = params.get("view");
    setViewerMode(["explorer", "compare", "terminal"].includes(view) ? view : "presentation");
  }
}

function showChapter() {
  const scene = demoScenes[demoIndex];
  text($("scene-context"), scene.context);
  text($("scene-title"), scene.title);
  text($("scene-explanation"), scene.explanation);
  $("presentation-scene").style.setProperty("--stage-accent", `var(--stage-${scene.tone})`);
  const graphic = dom("div", {class: "scene-graphic scene-enter", id: "scene-graphic"});
  scene.graphic(graphic);
  $("scene-graphic").replaceWith(graphic);
  for (const [i, button] of [...$("presentation-chapters").children].entries()) {
    if (i === demoIndex) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
  $("presentation-back").disabled = demoIndex === 0;
  $("presentation-next").disabled = demoIndex === demoScenes.length - 1;
  updatePresentationControls();
}

function updatePresentationControls() {
  if (!demoScenes.length) return;
  let action = "Run demo";
  let status = `${demoIndex + 1} of ${demoScenes.length} · ${demoScenes.reduce((s, x) => s + x.seconds, 0)} sec replay`;
  if (demoTimer !== null) {
    action = "Pause";
    status = `${demoIndex + 1} of ${demoScenes.length} · Playing`;
  } else if (demoFinished) {
    action = "Run again";
    status = "Replay complete";
  } else if (demoStarted) {
    action = "Resume";
    status = `${demoIndex + 1} of ${demoScenes.length} · Paused`;
  }
  text($("presentation-run"), action);
  text($("presentation-status"), status);
}

function stopPresentation() {
  clearTimeout(demoTimer);
  demoTimer = null;
  updatePresentationControls();
}

function queueNextChapter() {
  demoTimer = setTimeout(() => {
    demoTimer = null;
    if (demoIndex === demoScenes.length - 1) {
      demoFinished = true;
      updatePresentationControls();
      return;
    }
    demoIndex++;
    showChapter();
    queueNextChapter();
  }, demoScenes[demoIndex].seconds * 1000);
  updatePresentationControls();
}

function goToChapter(index) {
  const playing = demoTimer !== null;
  stopPresentation();
  demoIndex = index;
  demoFinished = false;
  showChapter();
  if (playing) queueNextChapter();
}

$("presentation-run").addEventListener("click", () => {
  if (demoTimer !== null) {
    stopPresentation();
    return;
  }
  if (!demoStarted || demoFinished) goToChapter(0);
  demoStarted = true;
  queueNextChapter();
});
$("presentation-back").addEventListener("click", () => goToChapter(demoIndex - 1));
$("presentation-next").addEventListener("click", () => goToChapter(demoIndex + 1));
$("show-presentation").addEventListener("click", () => setViewerMode("presentation"));
$("show-explorer").addEventListener("click", () => setViewerMode("explorer"));
$("presentation-evidence").addEventListener("click", () => {
  const {run, depth} = demoScenes[demoIndex];
  openRecordedRun(bundle.runs.indexOf(run), depth);
  $("run").focus();
});
