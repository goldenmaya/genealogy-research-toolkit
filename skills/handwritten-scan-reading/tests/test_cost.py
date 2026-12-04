"""Cost script tests: dedup by message id, Haiku 5.5 per-request tier, unknown model unpriced.
Run: python3 skills/handwritten-scan-reading/tests/test_cost.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

S = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "cost_from_transcripts.py")


def msg(mid, model, inp, cr, out=1000):
    return json.dumps({"message": {"id": mid, "model": model, "usage": {
        "input_tokens": inp, "output_tokens": out, "cache_creation_input_tokens": 0, "cache_read_input_tokens": cr}}})


def run(lines):
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "a.jsonl")
        with open(p, "w") as f:
            f.write("\n".join(lines) + "\n")
        r = subprocess.run([sys.executable, "-I", S, p, "--json"], capture_output=True, text=True)
    return r, (json.loads(r.stdout) if r.stdout.strip() else None)


class Cost(unittest.TestCase):
    def test_haiku_threshold_per_request(self):
        r, j = run([msg("a", "claude-haiku-5-5", 1000, 0), msg("b", "claude-haiku-5-5", 10, 150000)])
        exp = (1000 * 0.10 + 1000 * 0.50 + 10 * 0.50 + 150000 * 0.05 + 1000 * 2.50) / 1e6
        self.assertAlmostEqual(j["rows"][0]["cost_usd"], exp, places=4)

    def test_dedup_by_message_id(self):
        r, j = run([msg("a", "claude-opus-5-5", 100, 0), msg("a", "claude-opus-5-5", 100, 0)])
        self.assertEqual(j["unique_messages"], 1)

    def test_unknown_model_unpriced(self):
        r, j = run([msg("a", "claude-unknown-9", 100, 0)])
        self.assertIsNone(j["rows"][0]["cost_usd"])
        self.assertIn("no price", r.stderr)

    def test_fable_and_opus_prices(self):
        r, j = run([msg("a", "claude-fable-5-2", 1000000, 0, 0), msg("b", "claude-opus-5-5", 1000000, 0, 0)])
        by = {x["model"]: x["cost_usd"] for x in j["rows"]}
        self.assertAlmostEqual(by["claude-fable-5-2"], 8.0)
        self.assertAlmostEqual(by["claude-opus-5-5"], 4.0)


def tmsg(mid, ts, model="claude-opus-5-5", inp=1000000, out=0, w5=0, w1=0):
    return json.dumps({"timestamp": ts, "message": {"id": mid, "model": model, "usage": {
        "input_tokens": inp, "output_tokens": out, "cache_creation_input_tokens": w5 + w1, "cache_read_input_tokens": 0,
        "cache_creation": {"ephemeral_5m_input_tokens": w5, "ephemeral_1h_input_tokens": w1}}}})


def run_args(lines, *args, name="a.jsonl", fmt="--json"):
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, name)
        with open(p, "w") as f:
            f.write("\n".join(lines) + "\n")
        r = subprocess.run([sys.executable, "-I", S, p, *args, fmt] if fmt else [sys.executable, "-I", S, p, *args],
                           capture_output=True, text=True)
    return r, (json.loads(r.stdout) if fmt == "--json" and r.stdout.strip() else None)


WIN = [tmsg("a", "2026-12-04T08:00:00.000Z"), tmsg("b", "2026-12-04T10:00:00.000Z"), tmsg("c", "2026-12-04T12:00:00.000Z")]


class Window(unittest.TestCase):
    def test_since_until(self):
        _, j = run_args(WIN, "--since", "2026-12-04T09:00:00Z", "--until", "2026-12-04T11:00:00Z")
        self.assertEqual(j["unique_messages"], 1)
        _, j = run_args(WIN, "--since", "2026-12-04T09:00:00Z")
        self.assertEqual(j["unique_messages"], 2)
        _, j = run_args(WIN, "--until", "2026-12-04T09:00:00+00:00")
        self.assertEqual(j["unique_messages"], 1)

    def test_no_window_counts_all(self):
        _, j = run_args(WIN)
        self.assertEqual(j["unique_messages"], 3)

    def test_bad_time(self):
        r, _ = run_args(WIN, "--since", "yesterday")
        self.assertNotEqual(r.returncode, 0)

    def test_empty_window(self):
        r, _ = run_args(WIN, "--since", "2027-01-01T00:00:00Z")
        self.assertNotEqual(r.returncode, 0)


class Forecast(unittest.TestCase):
    def test_forecast_json(self):
        _, j = run_args(WIN[:2], "--forecast", "2", "10")
        f = j["forecast"]
        self.assertAlmostEqual(f["per_unit_usd"], 4.0)
        self.assertAlmostEqual(f["forecast_total_usd"], 40.0)
        self.assertAlmostEqual(f["remaining_usd"], 32.0)
        self.assertEqual(f["forecast_total_tokens"], 10000000)
        self.assertEqual(f["remaining_tokens"], 8000000)

    def test_forecast_text_and_caveat(self):
        r, _ = run_args(WIN[:2], "--forecast", "2", "10", fmt=None)
        self.assertEqual(r.returncode, 0)
        self.assertIn("Forecast", r.stdout)
        self.assertIn("on a Pro/Max subscription no money is charged", r.stdout)
        self.assertIn("2026-12-02", r.stdout)

    def test_forecast_csv(self):
        r, _ = run_args(WIN[:2], "--forecast", "2", "10", fmt="--csv")
        self.assertIn("FORECAST", r.stdout)

    def test_done_zero(self):
        r, _ = run_args(WIN, "--forecast", "0", "10")
        self.assertEqual(r.returncode, 2)
        self.assertIn("DONE", r.stderr)

    def test_total_below_done(self):
        r, _ = run_args(WIN, "--forecast", "5", "3")
        self.assertEqual(r.returncode, 2)


class SetupUntil(unittest.TestCase):
    # Setup dialogue (8:00), pilot of 2 files (10:00 and 12:00); each message 1M Opus input = 4 USD.
    def test_setup_counted_once(self):
        _, j = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z", "--forecast", "2", "10")
        f = j["forecast"]
        self.assertAlmostEqual(f["setup_usd"], 4.0)
        self.assertAlmostEqual(f["per_unit_usd"], 4.0)           # (12 - 4) / 2
        self.assertAlmostEqual(f["forecast_total_usd"], 44.0)    # 4 once + 4 x 10
        self.assertAlmostEqual(f["remaining_usd"], 32.0)
        self.assertEqual(f["setup_tokens"], 1000000)
        self.assertEqual(f["forecast_total_tokens"], 11000000)
        # without it the setup is multiplied with the files: 12 / 2 x 10
        _, j = run_args(WIN, "--forecast", "2", "10")
        self.assertAlmostEqual(j["forecast"]["forecast_total_usd"], 60.0)
        self.assertNotIn("setup_usd", j["forecast"])

    def test_setup_with_as_model_and_text(self):
        _, j = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z", "--forecast", "2", "10",
                        "--as-model", "claude-sonnet-5-5")
        self.assertAlmostEqual(j["forecast"]["forecast_total_usd"], 22.0)   # Sonnet 2 USD per message: 2 + 2 x 10
        r, _ = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z", "--forecast", "2", "10", fmt=None)
        self.assertIn("One-time setup", r.stdout)

    def test_needs_forecast_and_window(self):
        r, _ = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z")
        self.assertEqual(r.returncode, 2)
        self.assertIn("--forecast", r.stderr)
        r, _ = run_args(WIN, "--since", "2026-12-04T09:30:00Z", "--setup-until", "2026-12-04T09:00:00Z",
                        "--forecast", "1", "10")
        self.assertEqual(r.returncode, 2)
        r, _ = run_args(WIN, "--setup-until", "nonsense", "--forecast", "1", "10")
        self.assertNotEqual(r.returncode, 0)

    def test_csv_carries_the_setup_row(self):
        r, _ = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z", "--forecast", "2", "10", fmt="--csv")
        row = next(l for l in r.stdout.splitlines() if "FORECAST setup_until" in l)
        self.assertIn("2026-12-04T09:00:00Z,4.0,1000000", row)
        r, _ = run_args(WIN, "--forecast", "2", "10", fmt="--csv")
        self.assertNotIn("FORECAST setup_until", r.stdout)

    def test_interim_forecast_counts_setup_and_pilot_once(self):
        # Full run started at 11:00 after a pilot of 2 files; 3 of 11 files done, so 1 since the full-run start:
        # everything before 11:00 (8 USD) once, plus 4 USD per full-run file x (11 - 2).
        _, j = run_args(WIN, "--since", "2026-12-04T07:00:00Z", "--setup-until", "2026-12-04T11:00:00Z",
                        "--forecast", "1", "9")
        self.assertAlmostEqual(j["forecast"]["setup_usd"], 8.0)
        self.assertAlmostEqual(j["forecast"]["forecast_total_usd"], 44.0)

    def test_one_file_case(self):
        # N = 1: the pilot is the whole run, --forecast 1 1.
        _, j = run_args(WIN, "--setup-until", "2026-12-04T09:00:00Z", "--forecast", "1", "1")
        self.assertAlmostEqual(j["forecast"]["forecast_total_usd"], 12.0)
        self.assertAlmostEqual(j["forecast"]["remaining_usd"], 0.0)


class AsModel(unittest.TestCase):
    def test_reprices_all_usage_as_another_model(self):
        lines = [tmsg("a", "2026-12-04T10:00:00Z", inp=1000000),
                 tmsg("b", "2026-12-04T10:00:00Z", model="claude-sonnet-5-5", inp=1000000)]
        _, j = run_args(lines, "--as-model", "claude-sonnet-5-5", "--forecast", "2", "4")
        self.assertTrue(j["estimate"])
        self.assertEqual(j["as_model"], "claude-sonnet-5-5")
        self.assertAlmostEqual(j["grand_total"]["cost_usd"], 4.0)   # 2 x 1M input at the Sonnet rate 2.0
        self.assertAlmostEqual(j["forecast"]["forecast_total_usd"], 8.0)
        self.assertEqual(set(j["by_model"]), {"claude-opus-5-5", "claude-sonnet-5-5"})   # actual models kept
        self.assertIn("ESTIMATE", j["api_prices_caveat"])
        _, j = run_args(lines)
        self.assertAlmostEqual(j["grand_total"]["cost_usd"], 6.0)   # without it: actual models, 4.0 + 2.0

    def test_text_is_labelled_and_unknown_model_refused(self):
        r, _ = run_args(WIN[:1], "--as-model", "claude-sonnet-5-5", fmt=None)
        self.assertIn("ESTIMATE", r.stdout)
        r, _ = run_args(WIN[:1], "--as-model", "claude-unknown-9")
        self.assertEqual(r.returncode, 2)
        self.assertIn("--as-model", r.stderr)
        r, _ = run_args(WIN[:1], "--as-model", "claude-x-1", "--price", "claude-x-1=1,1,1,1,1")
        self.assertEqual(r.returncode, 0, r.stderr)


class Breakdown(unittest.TestCase):
    def test_kinds_models_roles_caveat_json(self):
        lines = [tmsg("a", "2026-12-04T10:00:00Z", inp=10, out=20, w5=30, w1=40),
                 tmsg("b", "2026-12-04T10:00:00Z", model="claude-sonnet-5-5", inp=1, out=2)]
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "s", "subagents"))
            main = os.path.join(d, "s.jsonl")
            sub = os.path.join(d, "s", "subagents", "agent-x.jsonl")
            with open(main, "w") as f:
                f.write(lines[0] + "\n")
            with open(sub, "w") as f:
                f.write(lines[1] + "\n")
            r = subprocess.run([sys.executable, "-I", S, main, os.path.join(d, "s", "subagents"), "--json"], capture_output=True, text=True)
        j = json.loads(r.stdout)
        g = j["grand_total"]
        self.assertEqual((g["input"], g["output"], g["cache_write_5m"], g["cache_write_1h"]), (11, 22, 30, 40))
        self.assertEqual(set(j["by_model"]), {"claude-opus-5-5", "claude-sonnet-5-5"})
        self.assertEqual(set(j["by_role"]), {"main session", "subagent"})
        self.assertEqual(j["price_table_date"], "2026-12-02")
        self.assertIn("Pro/Max", j["api_prices_caveat"])


class Paths(unittest.TestCase):
    def test_missing_subagents_dir_is_skipped(self):
        with tempfile.TemporaryDirectory() as d:
            main = os.path.join(d, "s.jsonl")
            with open(main, "w") as f:
                f.write(tmsg("a", "2026-12-04T10:00:00Z") + "\n")
            r = subprocess.run([sys.executable, "-I", S, main, os.path.join(d, "s", "subagents"), "--json"],
                               capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("skipped", r.stderr)
        self.assertEqual(json.loads(r.stdout)["unique_messages"], 1)

    def test_nothing_left_exits_2(self):
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, "-I", S, os.path.join(d, "missing.jsonl"), os.path.join(d, "nodir")],
                               capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("no .jsonl transcripts", r.stderr)


class ByAgent(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        os.makedirs(os.path.join(d, "s", "subagents"))
        self.main = os.path.join(d, "s.jsonl")
        with open(self.main, "w") as f:
            f.write(tmsg("a", "2026-12-04T10:00:00Z") + "\n")
        with open(os.path.join(d, "s", "subagents", "agent-x.jsonl"), "w") as f:
            f.write(tmsg("b", "2026-12-04T10:00:00Z", model="claude-sonnet-5-5") + "\n")
        self.sub = os.path.join(d, "s", "subagents")

    def tearDown(self):
        self.tmp.cleanup()

    def run_fmt(self, *fmt):
        return subprocess.run([sys.executable, "-I", S, self.main, self.sub, *fmt], capture_output=True, text=True)

    def test_text_shows_by_agent(self):
        r = self.run_fmt()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("by agent ", r.stdout)
        tail = r.stdout.split("by agent ", 1)[1]
        self.assertIn("agent-x", tail)
        self.assertIn("\ns ", tail)

    def test_csv_shows_by_agent(self):
        r = self.run_fmt("--csv")
        self.assertIn("SUBTOTAL agent: agent-x", r.stdout)
        self.assertIn("SUBTOTAL agent: s", r.stdout)

    def test_json_by_agent(self):
        j = json.loads(self.run_fmt("--json").stdout)
        self.assertEqual(set(j["by_agent"]), {"s", "agent-x"})


if __name__ == "__main__":
    unittest.main()
