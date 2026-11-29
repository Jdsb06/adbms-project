"""Integration regressions using the two custom SQLite trace shells."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from capture_traces import capture, capture_sql, query_definitions
from planner_trace import PREFIX_TRACE_MASK, TraceError, parse_trace, path_labels

BUILDS = ROOT / "build/connected-prefix"
BASELINE = BUILDS / "baseline-trace/sqlite3d"
MODIFIED = BUILDS / "modified-trace/sqlite3d"
TPCH = ROOT / "data/tpch-sf1/tpch.db"
FIXTURES = ROOT / "experiments/connected-prefix/benchmarks"

CHAIN = "a AS x JOIN b AS y ON x.k=y.ak JOIN c AS z ON y.k=z.bk"


def shell(binary, db, sql, readonly=True):
    args = [str(binary), "-bail", "-batch", "-json"]
    if readonly:
        args.append("-readonly")
    return subprocess.run([*args, str(db)], input=sql, check=True, text=True,
                          capture_output=True, timeout=30).stdout


@unittest.skipUnless(BASELINE.is_file() and MODIFIED.is_file(), "Build both trace shells first")
class ConnectedPrefixTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.db = Path(temp.name) / "joins.db"
        shell(BASELINE, cls.db, """
            CREATE TABLE a(k INTEGER PRIMARY KEY, parent INTEGER, label TEXT);
            CREATE TABLE b(k INTEGER PRIMARY KEY, ak INTEGER);
            CREATE TABLE c(k INTEGER PRIMARY KEY, bk INTEGER);
            INSERT INTO a VALUES (1, NULL, 'keep'), (2, 1, 'other'), (3, 1, 'other');
            INSERT INTO b VALUES (4, 1), (5, 2), (6, 1), (7, 99);
            INSERT INTO c VALUES (8, 4), (9, 4), (10, 5), (11, 99);
            CREATE INDEX b_ak ON b(ak);
            CREATE INDEX c_bk ON c(bk);
            CREATE INDEX a_parent ON a(parent);
            ANALYZE;
        """, readonly=False)

    def compare(self, sql, mode, *, db=None, same_plan=False, expected=None,
                single_block=True):
        db = db or self.db
        traces = [capture_sql(binary, db, sql, 30, PREFIX_TRACE_MASK)[0]
                  for binary in (BASELINE, MODIFIED)]
        rows = [sorted(json.dumps(row, sort_keys=True) for row in
                       json.loads(shell(binary, db, sql) or "[]"))
                for binary in (BASELINE, MODIFIED)]
        self.assertEqual(rows[0], rows[1])
        if expected is not None:
            self.assertEqual(len(rows[1]), expected)
        if single_block:
            self.assertEqual([len(trace["blocks"]) for trace in traces], [1, 1])
        baseline, modified = (trace["blocks"][0] for trace in traces)
        self.assertEqual({p["prefix_mode"] for p in modified["passes"]}, {mode})
        if mode != "connected":
            self.assertNotIn("DisconnectedPrune", modified["event_counts"])
        if same_plan:
            self.assertEqual(traces[0]["eqp"], traces[1]["eqp"])
        return baseline, modified

    def test_two_table_join(self):
        self.compare("SELECT x.k AS a_id,y.k AS b_id FROM a x JOIN b y ON x.k=y.ak;",
                     "connected", expected=3)

    def test_chain_with_selective_filter_and_index_options(self):
        for from_clause in (CHAIN, CHAIN.replace("b AS y", "b AS y NOT INDEXED"),
                            CHAIN.replace("b AS y", "b AS y INDEXED BY b_ak")):
            with self.subTest(from_clause=from_clause):
                _, modified = self.compare(
                    f"SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id FROM {from_clause} "
                    "WHERE x.label='keep';", "connected", expected=2)
                self.assertGreater(modified["event_counts"]["DisconnectedPrune"], 0)

    def test_star_can_connect_to_an_earlier_table(self):
        _, modified = self.compare("""
            SELECT x.k AS center,y.k AS b_id,z.k AS a_id FROM a x
            JOIN b y ON x.k=y.ak JOIN a z ON x.k=z.parent;
        """, "connected", expected=4)
        depth3 = modified["passes"][0]["rounds"][2]["events"]
        orders = [path_labels(modified, e["path"]) for e in depth3
                  if e["kind"] in ("New", "Update", "Skip")]
        self.assertTrue(any(order[0] == "x" and set(order[1:]) == {"y", "z"}
                            for order in orders), orders)

    def test_disconnected_graph(self):
        self.compare("SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id "
                     "FROM a x JOIN b y ON x.k=y.ak, c z;",
                     "disconnected-graph", same_plan=True, expected=12)

    def test_explicit_cross_with_connected_predicates_retains_order(self):
        _, modified = self.compare(
            "SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id "
            "FROM a x CROSS JOIN b y ON x.k=y.ak JOIN c z ON y.k=z.bk;",
            "join-barrier", same_plan=True, expected=3)
        order = path_labels(modified, modified["solution"]["path"])
        self.assertLess(order.index("x"), order.index("y"))

    def test_outer_joins_including_strength_reduction(self):
        for join, expected in (("LEFT", 4), ("RIGHT", 4), ("FULL", 5)):
            with self.subTest(join=join):
                self.compare(f"SELECT x.k AS a_id,y.k AS b_id FROM a x {join} JOIN b y "
                             "ON x.k=y.ak;", "join-barrier", same_plan=True,
                             expected=expected, single_block=join == "LEFT")
        self.compare("SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id "
                     "FROM a x LEFT JOIN b y ON x.k=y.ak "
                     "JOIN c z ON y.k=z.bk WHERE y.k IS NOT NULL;",
                     "join-barrier", same_plan=True, expected=3)

    def test_self_join_aliases_are_distinct(self):
        _, modified = self.compare("""
            SELECT x.k AS root,y.k AS child,z.k AS other FROM a x
            JOIN a y ON x.k=y.parent JOIN b z ON y.k=z.ak;
        """, "connected", expected=1)
        loops = modified["loops"].values()
        masks = {loop["alias"]: loop["self_mask"] for loop in loops}
        self.assertEqual(len(set(masks.values())), 3)
        self.assertIn(["x", "z"], [path_labels(modified, e["path"])
                                 for r in modified["passes"][0]["rounds"] for e in r["events"]
                                 if e["kind"] == "DisconnectedPrune"])

    def test_complex_predicate_and_subquery_fall_back(self):
        self.compare("SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id FROM "
                     + CHAIN + " WHERE x.k+1>z.k;", "predicate-shape", same_plan=True)
        self.compare("SELECT x.k AS a_id,y.k AS b_id,z.k AS c_id, "
                     "(SELECT count(*) FROM b WHERE ak=x.k) AS n FROM " + CHAIN + ";",
                     "subquery", same_plan=True, expected=3, single_block=False)

    def test_fact_and_selective_dimensions(self):
        db = self.db.with_name("fact.db")
        shell(BASELINE, db, (FIXTURES / "fact_setup.sql").read_text(), readonly=False)
        baseline, modified = self.compare((FIXTURES / "fact_dimensions.sql").read_text(),
                                          "connected", db=db, expected=1)
        self.assertEqual(path_labels(baseline, baseline["solution"]["path"]), ["a", "b", "f"])
        self.assertEqual(path_labels(modified, modified["solution"]["path"]), ["a", "f", "b"])
        self.assertGreater(modified["solution"]["cost"], baseline["solution"]["cost"])

    @unittest.skipUnless(TPCH.is_file(), "TPC-H SF1 database unavailable")
    def test_region_05_is_recorded_as_a_prune_without_a_cost(self):
        definition = query_definitions()[1]
        baseline, modified = [
            capture(binary, TPCH, definition, 30, PREFIX_TRACE_MASK)[:2]
            for binary in (BASELINE, MODIFIED)
        ]
        base_block, mod_block = (run["trace"]["blocks"][0] for run, _ in (baseline, modified))
        base_round, mod_round = (b["passes"][0]["rounds"][1] for b in (base_block, mod_block))
        self.assertIn("05", [path["path"] for path in base_round["retained"]])
        self.assertEqual([path["path"] for path in mod_round["retained"]], ["04", "26"])
        event, = (e for e in mod_round["events"] if e["path"] == "05")
        self.assertEqual((event["kind"], event["prefix_mask"], event["self_mask"],
                          event["neighbor_mask"]), ("DisconnectedPrune", 1, 4, 2))
        self.assertNotIn("cost", event)
        self.assertEqual(mod_block["solution"]["path"], "046")
        self.assertEqual(base_block["solution"]["cost"], mod_block["solution"]["cost"])
        self.assertEqual(baseline[0]["trace"]["eqp"], modified[0]["trace"]["eqp"])
        with self.assertRaisesRegex(TraceError, "contradicts its recorded masks"):
            parse_trace(modified[1].replace("prefix=0x1 self=0x4 neighbors=0x2",
                                           "prefix=0x1 self=0x4 neighbors=0x3", 1))

    @unittest.skipUnless(TPCH.is_file(), "TPC-H SF1 database unavailable")
    def test_q8_keeps_star_capacity_and_distinct_nation_aliases(self):
        definition = query_definitions()[3]
        base, mod = [
            capture(binary, TPCH, definition, 30, PREFIX_TRACE_MASK)[0]["trace"]
            for binary in (BASELINE, MODIFIED)
        ]
        before, after = (trace["blocks"][0] for trace in (base, mod))
        for block in (before, after):
            self.assertTrue(block["star_applied"])
            self.assertEqual([p["path_limit"] for p in block["passes"]], [18, 18])
        masks = {loop["alias"]: loop["self_mask"] for loop in after["loops"].values()}
        self.assertNotEqual(masks["n1"], masks["n2"])
        self.assertTrue(all(p["prefix_mode"] == "connected" for p in after["passes"]))
        self.assertGreater(after["event_counts"]["DisconnectedPrune"], 0)
        base_costed, mod_costed = [
            sum(r["counts"]["costed"] for p in block["passes"] for r in p["rounds"])
            for block in (before, after)
        ]
        self.assertLess(mod_costed, base_costed)
        self.assertEqual(base["eqp"], mod["eqp"])


if __name__ == "__main__":
    unittest.main()
