#!/usr/bin/env python3
"""Capture or time the connected-prefix experiment using the paired SQLite builds."""

import argparse
import csv
import json
import os
import platform
import statistics
import subprocess
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from capture_traces import ROOT, build_viewer, capture, digest, query_definitions
from planner_trace import COUNTER_KEYS, PREFIX_TRACE_MASK, TraceError, parse_trace, path_labels

EXPERIMENT = ROOT / "experiments/connected-prefix"
BUILD = ROOT / "build/connected-prefix"
TPCH = ROOT / "data/tpch-sf1/tpch.db"
FIXTURES = EXPERIMENT / "benchmarks"
CONFIGS = ("baseline", "modified")
FACT = {
    "id": "fact_dimensions", "title": "Fact table · selective dimensions",
    "sql_file": str(FIXTURES.relative_to(ROOT) / "fact_dimensions.sql"),
    "setting": "default",
    "graph": {"nodes": [{"id": alias, "table": table, "filter": label} for alias, table, label in
                        [("a", "dim_a", "tag = tag17"), ("f", "fact", ""), ("b", "dim_b", "tag = tag43")]],
              "edges": [{"from": "a", "to": "f", "predicate": "a.id = f.a_id"},
                        {"from": "b", "to": "f", "predicate": "b.id = f.b_id"}]},
}


def definitions():
    return [q for q in query_definitions() if q["id"] in {"join3", "q8_default"}] + [FACT]


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def cli(config):
    return BUILD / f"{config}-trace/sqlite3d"


def run_metadata():
    return {"captured_utc": datetime.now(timezone.utc).isoformat(),
            "platform": platform.platform(), "database_unchanged": True}


def summary(run):
    block, = run["trace"]["blocks"]
    counts = Counter()
    passes = []
    for search in block["passes"]:
        rounds = []
        for generation in search["rounds"]:
            c = generation["counts"]
            counts.update({k: c[k] for k in COUNTER_KEYS})
            rounds.append({**c, "retained_paths": generation["retained"],
                           "event_counts": dict(Counter(e["kind"] for e in generation["events"]))})
        passes.append({"attempt": search["id"] + 1, "capacity": search["path_limit"],
                       "mode": search["prefix_mode"], "rounds": rounds})
    solution = block["solution"]
    return {"counts": dict(counts), "event_counts": block["event_counts"],
            "passes": passes, "star_applied": block["star_applied"],
            "solution": {**solution, "order": path_labels(block, solution["path"]),
                         "access_methods": [block["loops"][code]["access"] for code in solution["path"]]},
            "eqp": run["trace"]["eqp"]}


def check_neighbors(run):
    block, = run["trace"]["blocks"]
    links = {frozenset((e["from"], e["to"])) for e in run["graph"]["edges"]}
    for search in block["passes"]:
        masks = {loop["alias"]: loop["self_mask"] for loop in search["loops"].values()}
        for generation in search["rounds"]:
            for event in generation["events"]:
                aliases = path_labels(block, event["path"])
                neighbors = sum(mask for alias, mask in masks.items()
                                if frozenset((alias, aliases[-1])) in links)
                if search["prefix_mode"] != "connected" or len(aliases) == 1:
                    continue
                disconnected = all(frozenset((alias, aliases[-1])) not in links
                                   for alias in aliases[:-1])
                if disconnected != (event["kind"] == "DisconnectedPrune"):
                    raise TraceError("Recorded search disagrees with declared join graph")
                if disconnected and neighbors != event["neighbor_mask"]:
                    raise TraceError("Disconnected candidate has wrong neighbor mask")


def trace_runs(workloads, databases, out, hashes):
    results = {"metadata": {**run_metadata(), "trace_mask": PREFIX_TRACE_MASK,
                            "where_c_sha256": digest(ROOT / "src/sqlite-src-3540100/src/where.c"),
                            "binaries": {c: digest(cli(c)) for c in CONFIGS},
                            "databases": hashes},
               "queries": {}}
    for definition in workloads:
        query = definition["id"]
        compared = {}
        for config in CONFIGS:
            run, raw, commands = capture(cli(config), databases[query], definition, 60, PREFIX_TRACE_MASK)
            check_neighbors(run)
            compared[config] = summary(run)
            (out / "traces" / f"{query}-{config}.trace.txt").write_text(raw)
            (out / "traces" / f"{query}-{config}.commands.txt").write_text(commands)
        base, mod = (compared[c] for c in CONFIGS)
        if base["star_applied"] != mod["star_applied"]:
            raise TraceError(f"Star heuristic changed for {query}")
        if ({p["capacity"] for p in base["passes"]} !=
                {p["capacity"] for p in mod["passes"]}):
            raise TraceError(f"N3 capacity changed for {query}")
        results["queries"][query] = compared
        print(query, "costed", base["counts"]["costed"], "->", mod["counts"]["costed"],
              "| pruned", mod["counts"]["disconnected"], flush=True)
    return results


def build_measure(config):
    directory = BUILD / f"{config}-timing"
    subprocess.run([os.environ.get("CC", "cc"), "-std=c11", "-Wall", "-Wextra", "-Werror", "-O2",
                    f"-I{directory}", str(FIXTURES / "measure.c"), str(directory / "libsqlite3.a"),
                    "-lm", "-lz", "-ldl", "-pthread", "-o", str(directory / "measure")], check=True)
    return directory / "measure"


def measure(binary, db, sql, warmup, trials, prep_batch, exec_batch):
    args = [str(binary), str(db), str(sql), *map(str, (warmup, trials, prep_batch, exec_batch))]
    output = subprocess.check_output(args, text=True, timeout=300)
    details = {"compile_options": [], "eqp": []}
    samples = {"prepare_ns": [], "execute_ns": []}
    for line in output.splitlines():
        key, *fields = line.split("\t")
        if key in samples:
            samples[key].append(float(fields[0]))
        elif key == "result":
            rows, hash_value, vm_steps = fields
            details.update(rows=int(rows), digest=hash_value, vm_steps=int(vm_steps))
        elif key == "sqlite":
            details["sqlite_version"], details["sqlite_source_id"] = fields
        elif key == "eqp":
            details["eqp"].append(fields[0])
        elif key == "option":
            details["compile_options"].append(fields[0])
        else:
            raise ValueError(f"Unexpected benchmark output: {line}")
    if any(len(values) != trials for values in samples.values()) or "digest" not in details:
        raise ValueError("Incomplete benchmark output")
    return samples, details


def eqp_details(lines):
    return [line.lstrip("| `-") for line in lines]


def timing_runs(workloads, databases, out, hashes, args):
    binaries = {c: build_measure(c) for c in CONFIGS}
    results = {"metadata": {**run_metadata(), "databases": hashes, "clock": "CLOCK_MONOTONIC",
                            "unit": "ns per statement", "warmup_samples_per_group": args.warmup,
                            "trials_per_group": args.trials, "groups": args.groups,
                            "group_orders": "baseline/modified, then modified/baseline; repeat",
                            "compiler": subprocess.check_output([os.environ.get("CC", "cc"), "--version"],
                                                                text=True).splitlines()[0],
                            "cpu_affinity": sorted(os.sched_getaffinity(0)),
                            "binaries": {c: digest(binaries[c]) for c in CONFIGS}},
               "queries": {}}
    records = []
    trace_path = out / "results/search.json"
    traced = json.loads(trace_path.read_text()) if trace_path.is_file() else None
    if traced and any(traced["metadata"]["databases"].get(k) != v for k, v in hashes.items()):
        raise ValueError("Trace database hashes differ. Capture traces for these databases first.")
    for definition in workloads:
        query = definition["id"]
        sql = ROOT / definition["sql_file"]
        prep_batch = 300
        exec_batch = {"join3": 8, "q8_default": 1, "fact_dimensions": 100}[query]
        collected = {config: {"prepare_ns": [], "execute_ns": []} for config in CONFIGS}
        details = {}
        for group in range(args.groups):
            order = CONFIGS if group % 2 == 0 else CONFIGS[::-1]
            for config in order:
                samples, info = measure(binaries[config], databases[query], sql, args.warmup,
                                        args.trials, prep_batch, exec_batch)
                if config in details and info != details[config]:
                    raise ValueError(f"Inconsistent result within {query}/{config}")
                details[config] = info
                for phase, values in samples.items():
                    collected[config][phase].extend(values)
                    records.extend((query, config, phase, group + 1, i + 1, value)
                                   for i, value in enumerate(values))
        for key in ("rows", "digest", "sqlite_version", "sqlite_source_id", "compile_options"):
            if details["baseline"][key] != details["modified"][key]:
                raise ValueError(f"{key} differs between the builds for {query}")
        comparison = {"prepare_batch": prep_batch, "execute_batch": exec_batch,
                      "identical_results": True, "configurations": {}}
        for config in CONFIGS:
            moments = {}
            for phase, values in collected[config].items():
                q1, _, q3 = statistics.quantiles(values, n=4, method="inclusive")
                moments[phase] = {"median": statistics.median(values), "q1": q1, "q3": q3,
                                  "iqr": q3 - q1, "samples": len(values)}
            if traced and query in traced["queries"]:
                template = traced["queries"][query][config]["eqp"]
                if details[config]["eqp"] != eqp_details(template):
                    raise ValueError(f"Timing build chose a different EQP for {query}/{config}")
            comparison["configurations"][config] = {**details[config], **moments}
        results["queries"][query] = comparison
        print(query, "identical results", details["baseline"]["rows"], details["baseline"]["digest"],
              flush=True)
    with (out / "results/timing.csv").open("w", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(("query", "configuration", "phase", "group", "trial", "ns_per_statement"))
        writer.writerows(records)
    return results


def make_viewer(out, target):
    bundle = json.loads((ROOT / "evidence/project.json").read_text())
    search = json.loads((out / "results/search.json").read_text())
    timing_path = out / "results/timing.json"
    timing = json.loads(timing_path.read_text()) if timing_path.is_file() else {}
    for definition in definitions():
        query = definition["id"]
        if query not in search["queries"]:
            continue
        for config in CONFIGS:
            raw = (out / "traces" / f"{query}-{config}.trace.txt").read_text()
            time = timing.get("queries", {}).get(query, {}).get("configurations", {}).get(config)
            recorded = search["queries"][query][config]
            database = "fact" if definition is FACT else "tpch"
            if time and (time["eqp"] != eqp_details(recorded["eqp"]) or
                         timing["metadata"]["databases"].get(database) !=
                         search["metadata"]["databases"].get(database)):
                time = None
            bundle["runs"].append({
                **definition, "id": f"{query}-{config}",
                "title": f"{definition['title']} · {config}",
                "sql": (ROOT / definition["sql_file"]).read_text(), "trace": parse_trace(raw),
                "experiment": {"query": query, "configuration": config,
                               "search": {key: recorded[key] for key in ("counts", "event_counts", "solution")},
                               "metadata": search["metadata"], "timing": time},
            })
    build_viewer(bundle, target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("traces", "timing", "all", "viewer"))
    parser.add_argument("--database", type=Path, default=TPCH)
    parser.add_argument("--output", type=Path, default=EXPERIMENT)
    parser.add_argument("--viewer", type=Path, default=ROOT / "viewer/index.html")
    parser.add_argument("--warmup", type=int, default=2)
    parser.add_argument("--trials", type=int, default=7)
    parser.add_argument("--groups", type=int, default=4)
    args = parser.parse_args()
    if args.warmup < 1 or args.trials < 2 or args.groups < 1:
        parser.error("Use at least one warm-up, two trials and one group")
    out = args.output.resolve()
    if args.phase == "viewer":
        make_viewer(out, args.viewer)
        return
    for name in ("traces", "results"):
        (out / name).mkdir(parents=True, exist_ok=True)
    if any(not cli(c).is_file() for c in CONFIGS):
        parser.error("Build the baseline and modified trace shells first")
    if not args.database.is_file():
        print(f"TPC-H database unavailable: {args.database}. Running the synthetic fixture only.")
    with tempfile.TemporaryDirectory() as work:
        fact_db = Path(work) / "fact.db"
        subprocess.run([str(cli("baseline")), "-bail", str(fact_db)],
                       input=(FIXTURES / "fact_setup.sql").read_text(), text=True, check=True)
        databases = {q["id"]: fact_db if q is FACT else args.database.resolve() for q in definitions()}
        workloads = [q for q in definitions() if databases[q["id"]].is_file()]
        files = {"fact" if q is FACT else "tpch": databases[q["id"]] for q in workloads}
        hashes = {name: digest(path) for name, path in files.items()}
        if args.phase in ("traces", "all"):
            search = trace_runs(workloads, databases, out, hashes)
            write_json(out / "results/search.json", search)
        if args.phase in ("timing", "all"):
            timing = timing_runs(workloads, databases, out, hashes, args)
            write_json(out / "results/timing.json", timing)
        for name, path in files.items():
            if digest(path) != hashes[name]:
                raise ValueError(f"{name} database changed during the experiment")


if __name__ == "__main__":
    main()
