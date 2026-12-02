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


if __name__ == "__main__":
    unittest.main()
