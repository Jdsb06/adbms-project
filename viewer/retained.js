let retainedLayout = "round";
let historyViewportWidth = 0;
let historyColumnWidth = 172;
const historyScroll = $("retained-history-scroll");

function selectRetainedPath(row, pass) {
  state.selection = {...row, kind: "Retained", pass: state.pass};
  highlightRetainedPath(pass, row.path);
  renderDetail();
}

function highlightRetainedPath(pass, path) {
  for (const node of $("retained-view").querySelectorAll("[data-retained-path]")) {
    const code = node.dataset.retainedPath;
    node.setAttribute("aria-pressed", String(code === path));
    node.toggleAttribute("data-lineage", path.startsWith(code));
  }
  for (const edge of $("search-graph").querySelectorAll("[data-child-path]")) {
    edge.toggleAttribute("data-lineage", path.startsWith(edge.dataset.childPath));
  }

  const lineage = $("retained-lineage");
  lineage.replaceChildren();
  if (!path) return;
  const steps = dom("ol", {class: "lineage-steps", "aria-label": "Loop order for the selected path"});
  for (const [i, alias] of labels(path, pass).entries()) {
    const item = dom("li", {}, alias);
    item.append(dom("code", {}, path.slice(0, i + 1)));
    steps.append(item);
  }
  lineage.append(dom("strong", {}, "Selected lineage"), steps);
}

function retainedPathAttributes(row, pass) {
  return {
    "data-retained-path": row.path,
    "aria-label": `Inspect retained path ${row.path}: ${labels(row.path, pass).join(" then ")}, cost ${row.cost}`,
  };
}

function isFinalPath(row, block) {
  return row.path.length === block.table_count && row.path === block.solution.path;
}

function renderRetainedCards(round, pass, block) {
  const cards = $("retained-cards");
  cards.replaceChildren();
  cards.scrollTop = 0;
  for (const row of round.retained) {
    const button = dom("button", {type: "button", class: "retained-card", ...retainedPathAttributes(row, pass)});
    const final = isFinalPath(row, block);
    button.toggleAttribute("data-final", final);
    const heading = dom("span", {class: "retained-card-head"});
    heading.append(dom("code", {}, row.path), dom("span", {}, `Cost ${row.cost}`));
    const origin = row.path.length > 1 ? `From ${row.path.slice(0, -1)}` : "First loop";
    button.append(heading, dom("span", {class: "retained-card-note"},
      `${origin} · + ${labels(row.path, pass).at(-1)}${final ? " · Final choice" : ""}`));
    button.addEventListener("click", () => selectRetainedPath(row, pass));
    cards.append(button);
  }
  if (!round.retained.length) cards.append(dom("p", {class: "note"}, "No retained paths in this round."));
}

function renderRetainedHistory(pass, block) {
  const graph = $("search-graph"), rounds = pass.rounds.slice(0, state.round + 1);
  historyViewportWidth = historyScroll.clientWidth;
  const available = historyViewportWidth - 12;
  const columnsToFit = Math.max(1, Math.min(rounds.length, Math.floor(available/172)));
  historyColumnWidth = Math.max(172, Math.min(186, Math.floor(available/columnsToFit)));
  const column = historyColumnWidth, nodeWidth = column - 21, nodeHeight = 32, rowGap = 39;
  const width = rounds.length * column + 12;
  const height = 49 + Math.max(1, ...rounds.map(round => round.retained.length)) * rowGap;
  graph.replaceChildren();
  graph.setAttribute("width", width);
  graph.setAttribute("height", height);
  graph.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const positions = new Map(), nodes = [];
  for (const [i, round] of rounds.entries()) {
    const x = 10 + i * column;
    const active = i === state.round;
    graph.append(svg("rect", {x:x-3, y:5, width:column-8, height:height-10, rx:7,
      class: active ? "history-lane current-lane" : "history-lane"}));
    graph.append(svg("text", {x:x+5, y:25, class:"history-title"},
      `Round ${round.depth} · ${round.retained.length} retained`));
    for (const [j, row] of round.retained.entries()) {
      const y = 36 + j * rowGap;
      positions.set(row.path, [x, y]);
      nodes.push({row, x, y, active});
    }
  }
  for (const {row, x, y} of nodes) {
    const parent = positions.get(row.path.slice(0, -1));
    if (!parent) continue;
    const [px, py] = parent, pyMid = py + nodeHeight/2, yMid = y + nodeHeight/2;
    graph.append(svg("path", {class:"history-edge", "data-child-path":row.path,
      d:`M ${px+nodeWidth} ${pyMid} C ${px+nodeWidth+9} ${pyMid}, ${x-9} ${yMid}, ${x} ${yMid}`}));
  }
  for (const {row, x, y, active} of nodes) {
    const group = svg("g", {role:"button", tabindex:0, class:"history-node", ...retainedPathAttributes(row, pass)});
    group.toggleAttribute("data-current", active);
    group.toggleAttribute("data-final", isFinalPath(row, block));
    group.append(svg("rect", {x, y, width:nodeWidth, height:nodeHeight, rx:5}),
      svg("text", {x:x+7, y:y+13, class:"history-code"}, row.path),
      svg("text", {x:x+7, y:y+25, class:"history-note"},
        `${labels(row.path, pass).at(-1)} · Cost ${row.cost}${isFinalPath(row, block) ? " · Final choice" : ""}`));
    const choose = () => selectRetainedPath(row, pass);
    group.addEventListener("click", choose);
    group.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        choose();
      }
    });
    graph.append(group);
  }
}

function revealSelectedHistory() {
  const scroll = historyScroll;
  if (scroll.hidden || $("retained-view").hidden) return;
  const node = scroll.querySelector('[aria-pressed="true"]');
  if (!node) return;
  const area = scroll.getBoundingClientRect(), target = node.getBoundingClientRect();
  const columnIndex = node.dataset.retainedPath.length - 1;
  const visibleColumns = Math.max(1, Math.floor((scroll.clientWidth - 12)/historyColumnWidth));
  if (target.right > area.right) scroll.scrollLeft = (columnIndex - visibleColumns + 1)*historyColumnWidth;
  if (target.left < area.left) scroll.scrollLeft = columnIndex*historyColumnWidth;
  if (target.bottom > area.bottom) scroll.scrollTop += target.bottom - area.bottom + 12;
  if (target.top < area.top) scroll.scrollTop += target.top - area.top - 35;
}

function updateHistoryNavigation() {
  const end = historyScroll.scrollWidth - historyScroll.clientWidth;
  $("history-navigation").hidden = retainedLayout !== "history" || end <= 1;
  $("history-earlier").disabled = historyScroll.scrollLeft <= 1;
  $("history-later").disabled = historyScroll.scrollLeft >= end - 1;
}

function renderRetainedSearch({round, pass, block}) {
  const history = retainedLayout === "history";
  $("retained-this-round").setAttribute("aria-pressed", String(!history));
  $("retained-history").setAttribute("aria-pressed", String(history));
  $("retained-cards").hidden = history;
  $("retained-history-scroll").hidden = !history;
  text($("retained-summary"), `Round ${round.depth} of ${block.table_count} · ${round.retained.length} retained · LogEst costs` +
    (history ? " · Links follow selection" : ""));
  if (history) renderRetainedHistory(pass, block);
  else renderRetainedCards(round, pass, block);
  const selected = state.selection ?? round.retained[0];
  highlightRetainedPath(pass, selected?.path ?? "");
  if (history) revealSelectedHistory();
  updateHistoryNavigation();
}

for (const [id, layout] of [["retained-this-round", "round"], ["retained-history", "history"]]) {
  $(id).addEventListener("click", () => {
    retainedLayout = layout;
    if (layout === "round" && state.selection?.path.length !== current().round.depth) state.selection = null;
    renderRetainedSearch(current());
    renderDetail();
  });
}

for (const [id, direction] of [["history-earlier", -1], ["history-later", 1]]) {
  $(id).addEventListener("click", () => {
    const columnIndex = Math.round(historyScroll.scrollLeft/historyColumnWidth);
    historyScroll.scrollLeft = (columnIndex + direction)*historyColumnWidth;
  });
}
historyScroll.addEventListener("scroll", updateHistoryNavigation, {passive:true});
new ResizeObserver(() => {
  if (!historyScroll.hidden && historyScroll.clientWidth &&
      historyScroll.clientWidth !== historyViewportWidth) renderRetainedSearch(current());
}).observe(historyScroll);

let inPageFullscreen = false;
let fullscreenPending = false;
const fullscreenViewer = $("viewer-main");
const fullscreenToggle = $("search-fullscreen");

function syncSearchFullscreen() {
  const active = document.fullscreenElement === fullscreenViewer || inPageFullscreen;
  fullscreenViewer.classList.toggle("viewer-fullscreen", active);
  fullscreenToggle.setAttribute("aria-pressed", String(active));
  text(fullscreenToggle, active ? "Exit full screen" : "Full screen");
  requestAnimationFrame(revealSelectedHistory);
}

fullscreenToggle.addEventListener("click", async () => {
  if (fullscreenPending) return;
  fullscreenPending = true;
  try {
    if (document.fullscreenElement === fullscreenViewer) {
      await document.exitFullscreen();
    } else if (inPageFullscreen) {
      inPageFullscreen = false;
    } else if (document.fullscreenEnabled && fullscreenViewer.requestFullscreen) {
      try {
        await fullscreenViewer.requestFullscreen();
      } catch {
        inPageFullscreen = true;
      }
    } else {
      inPageFullscreen = true;
    }
  } finally {
    fullscreenPending = false;
    syncSearchFullscreen();
  }
});

document.addEventListener("fullscreenchange", syncSearchFullscreen);
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !inPageFullscreen || fullscreenViewer.querySelector("dialog[open]")) return;
  inPageFullscreen = false;
  syncSearchFullscreen();
  fullscreenToggle.focus();
});
