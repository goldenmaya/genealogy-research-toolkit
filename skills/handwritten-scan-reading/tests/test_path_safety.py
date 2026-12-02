"""Path-safety tests: model-produced JSON must not be able to write or read outside its folders.
Run:  python3 skills/handwritten-scan-reading/tests/test_path_safety.py
Needs ImageMagick or Pillow for the zoom case."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

S = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts")
sys.path.insert(0, S)
import _img  # noqa: E402


def run(*args):
    return subprocess.run([sys.executable, "-I", *args], capture_output=True, text=True)


def review(img_path, field_id="f01"):
    return {"schema": 1, "pageTitle": "T", "records": [{"id": "R", "tab": "t", "title": "t", "fields": [
        {"id": field_id, "name": "Name", "reading": "x", "status": "confident",
         "img": img_path, "source_row": "| %s | Name | x | confident |" % field_id}]}]}


class PathSafety(unittest.TestCase):
    def test_safe_join_rejects(self):
        with tempfile.TemporaryDirectory() as d:
            for bad in ("../x.jpg", "a/../../x.jpg", "/etc/passwd", "C:/x", "a\\b", ""):
                with self.assertRaises(_img.ToolError, msg=bad):
                    _img.safe_join(d, bad)
            self.assertTrue(_img.safe_join(d, "sub/ok.jpg").startswith(d))

    def test_safe_join_rejects_symlink_escape(self):
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as outside:
            os.symlink(outside, os.path.join(d, "link"))
            with self.assertRaises(_img.ToolError):
                _img.safe_join(d, "link/x.jpg")

    def test_check_id(self):
        for bad in ("../evil", "a/b", "..", "", "a b", None, "x\\y"):
            with self.assertRaises(_img.ToolError, msg=repr(bad)):
                _img.check_id(bad)
        self.assertEqual(_img.check_id("f01-a_b.c"), "f01-a_b.c")

    def test_build_review_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, "ok.jpg"), "wb").write(b"x")
            for bad in ("../ok.jpg", "/etc/hosts", "sub/../../ok.jpg"):
                p = os.path.join(d, "data.json")
                json.dump(review(bad), open(p, "w"))
                r = run(os.path.join(S, "build_review.py"), p, "--img-dir", d, "--out", os.path.join(d, "site"), "--validate-only")
                self.assertEqual(r.returncode, 1, bad + r.stdout)
                self.assertIn("unsafe image path", r.stdout)
            json.dump(review("ok.jpg", "../evil"), open(p, "w"))
            r = run(os.path.join(S, "build_review.py"), p, "--img-dir", d, "--out", os.path.join(d, "site"), "--validate-only")
            self.assertEqual(r.returncode, 1)
            self.assertIn("unsafe field id", r.stdout)

    def test_zoom_rejects_malicious_field_id(self):
        with tempfile.TemporaryDirectory() as d:
            img = os.path.join(d, "s.png")
            if _img.HAVE_PIL:
                from PIL import Image
                Image.new("RGB", (200, 100), "white").save(img)
            elif _img._MAGICK:
                subprocess.run([_img._MAGICK, "-size", "200x100", "xc:white", img], check=True)
            else:
                self.skipTest("no image backend")
            fj = os.path.join(d, "r.json")
            json.dump({"fields": [{"id": "../../escaped", "crop": [0, 0, 50, 50]}]}, open(fj, "w"))
            out = os.path.join(d, "out", "f")
            r = run(os.path.join(S, "zoom.py"), img, out, "--fields-json", fj, "--tones", "orig")
            self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
            self.assertFalse(os.path.exists(os.path.join(d, "escaped.jpg")))
            self.assertIn("unsafe field id", r.stderr)


if __name__ == "__main__":
    unittest.main()
