"""elar_pack.py tests on synthetic files (no real scans, names or ids).
Cyrillic strings below are deliberate: they mimic the site's file names, its short text error and
case folder names, and test that the packer keeps non-Latin letters and normalizes them (NFC).
Run: python3 skills/elar-archive/tests/test_pack.py"""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

S = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts")
sys.path.insert(0, S)
import elar_pack as P  # noqa: E402

STEM = "Ф1Оп2Д3_"  # synthetic Cyrillic stem, like the site's names (F1 Inv2 Case3)


def fake_jpeg(w, h, eoi=True, pad=b""):
    app0 = bytes([0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])
    sof = bytes([0xFF, 0xC0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
    body = b"\xff\xd8" + app0 + sof + b"\x00" * 16 + pad
    return body + (b"\xff\xd9" if eoi else b"")


class Sanitize(unittest.TestCase):
    def test_keeps_cyrillic_and_replaces_reserved(self):
        # a Russian case title ("F 1 inv.2 c.3 Church of the village "New": births")
        self.assertEqual(P.sanitize_name('Ф 1 оп.2 д.3 Церковь села "Новое": о рождении'),
                         "Ф 1 оп.2 д.3 Церковь села _Новое__ о рождении")  # the same title: quotes and colon became "_"
        self.assertEqual(P.sanitize_name("a/b\\c|d?e*f"), "a_b_c_d_e_f")

    def test_trims_and_collapses(self):
        self.assertEqual(P.sanitize_name("  x \t y . "), "x y")
        self.assertEqual(P.sanitize_name("..."), "_")
        self.assertEqual(P.sanitize_name("CON"), "_CON")

    def test_nfc_and_length(self):
        decomposed = "Й"  # Cyrillic I + combining breve (decomposed); NFC gives the short I
        self.assertEqual(P.sanitize_name(decomposed), "Й")  # the NFC-composed short I
        self.assertEqual(len(P.sanitize_name("я" * 400)), 150)  # a Cyrillic letter repeated: length limit


class Index(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(P.parse_index(STEM + "0000.jpg", STEM), (0, 0))
        self.assertEqual(P.parse_index(STEM + "0200.jpg", STEM), (200, 0))
        self.assertEqual(P.parse_index(STEM + "0007 (2).jpg", STEM), (7, 2))
        self.assertEqual(P.parse_index(STEM + "0007.JPEG", STEM), (7, 0))
        self.assertIsNone(P.parse_index(STEM + "07.jpg", STEM))
        self.assertIsNone(P.parse_index("Other_0001.jpg", STEM))
        self.assertIsNone(P.parse_index(STEM + "0001.jpg.crdownload", STEM))
        self.assertIsNone(P.parse_index(STEM + "0001.png", STEM))

    def test_parse_nfd_filename(self):
        # macOS may hand back decomposed names.
        import unicodedata
        nfd = unicodedata.normalize("NFD", "Й_") + "0003.jpg"  # a decomposed Cyrillic stem, as macOS may return it
        self.assertEqual(P.parse_index(nfd, "Й_"), (3, 0))  # same stem in NFC

    def test_completeness(self):
        self.assertEqual(P.completeness([0, 1, 3, 9], 4), {"missing": [2], "unexpected": [9]})
        self.assertEqual(P.completeness(range(5), 5), {"missing": [], "unexpected": []})


class Jpeg(unittest.TestCase):
    def test_info_and_errors(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "a.jpg")
            p.write_bytes(fake_jpeg(5362, 8191))
            i = P.jpeg_info(p)
            self.assertEqual((i["width"], i["height"]), (5362, 8191))
            self.assertEqual(len(i["sha256"]), 64)
            p.write_bytes(fake_jpeg(10, 10, pad=b"\x00" * 3) + b"\x00\x00")
            self.assertEqual(P.jpeg_info(p)["width"], 10)
            p.write_bytes(fake_jpeg(10, 10, eoi=False))
            self.assertRaises(ValueError, P.jpeg_info, p)
            p.write_bytes("Ошибка получения данных".encode())   # the site's text error ("Error getting data")
            self.assertRaises(ValueError, P.jpeg_info, p)


class Pack(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dl = Path(self.tmp.name, "dl")
        self.dest = Path(self.tmp.name, "out", "Дело 3")   # "Case 3"
        self.dl.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, name, data):
        Path(self.dl, name).write_bytes(data)

    def test_complete_run_and_manifest(self):
        for i in range(3):
            self.put(f"{STEM}{i:04d}.jpg", fake_jpeg(100 + i, 200))
        self.put("unrelated.jpg", fake_jpeg(1, 1))
        m = P.pack(self.dl, self.dest, STEM, 3, source="https://example.invalid/list", title="Case", level=13)
        self.assertTrue(m["complete"])
        self.assertEqual(m["received_files"], 3)
        self.assertEqual([f["name"] for f in m["files"]], [f"{STEM}{i:04d}.jpg" for i in range(3)])
        self.assertEqual(m["pixel_sizes"], ["100x200", "101x200", "102x200"])
        self.assertTrue(Path(self.dl, "unrelated.jpg").exists())
        self.assertFalse(any(p.name.startswith(STEM) for p in self.dl.iterdir()))
        disk = json.loads(Path(self.dest, "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(disk["declared_files"], 3)
        self.assertEqual(disk["deep_zoom_level"], 13)
        self.assertEqual(disk["total_bytes"], sum(f["bytes"] for f in disk["files"]))

    def test_missing_invalid_and_duplicates(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10, eoi=False))     # truncated
        self.put(f"{STEM}0001.jpg", fake_jpeg(10, 10, eoi=False))     # truncated, then a good duplicate
        time.sleep(0.01)
        self.put(f"{STEM}0001 (1).jpg", fake_jpeg(10, 10))
        m = P.pack(self.dl, self.dest, STEM, 3)
        self.assertFalse(m["complete"])
        self.assertEqual(m["missing_indices"], [0, 2])
        self.assertEqual([i["index"] for i in m["invalid"]], [0])
        self.assertEqual(m["files"][0]["name"], f"{STEM}0001.jpg")

    def test_top_up_counts_existing_dest(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        P.pack(self.dl, self.dest, STEM, 2)
        self.put(f"{STEM}0001.jpg", fake_jpeg(10, 10))
        m = P.pack(self.dl, self.dest, STEM, 2)
        self.assertTrue(m["complete"])
        self.assertEqual(m["received_files"], 2)

    def test_min_side_and_dry_run(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        m = P.pack(self.dl, self.dest, STEM, 1, min_side=100, dry_run=True)
        self.assertFalse(m["complete"])
        self.assertIn("too small", m["invalid"][0]["error"])
        self.assertTrue(Path(self.dl, f"{STEM}0000.jpg").exists())
        self.assertFalse(Path(self.dest, "manifest.json").exists())

    def test_invalid_dest_file_is_replaced_by_valid_download(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(10, 10, eoi=False))   # broken, from an older run
        self.put(f"{STEM}0000.jpg", fake_jpeg(20, 30))
        m = P.pack(self.dl, self.dest, STEM, 1)
        self.assertTrue(m["complete"], m)
        self.assertEqual(m["invalid"], [])
        self.assertEqual(P.jpeg_info(Path(self.dest, f"{STEM}0000.jpg"))["width"], 20)
        self.assertFalse(Path(self.dl, f"{STEM}0000.jpg").exists())
        self.assertFalse(any(p.name.endswith(".part") for p in self.dest.iterdir()))

    def test_too_small_dest_file_is_checked_and_replaced(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(10, 10))
        Path(self.dest, f"{STEM}0001.jpg").write_bytes(fake_jpeg(10, 10))
        self.put(f"{STEM}0000.jpg", fake_jpeg(200, 300))
        m = P.pack(self.dl, self.dest, STEM, 2, min_side=100)
        self.assertEqual([f["index"] for f in m["files"]], [0])
        self.assertEqual(m["missing_indices"], [1])
        self.assertEqual([(i["index"], i["where"]) for i in m["invalid"]], [(1, "dest")])
        self.assertIn("too small", m["invalid"][0]["error"])

    def test_valid_dest_file_is_kept_without_overwrite(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(10, 10))
        self.put(f"{STEM}0000.jpg", fake_jpeg(20, 20))
        m = P.pack(self.dl, self.dest, STEM, 1)
        self.assertEqual(m["files"][0]["width"], 10)
        self.assertTrue(Path(self.dl, f"{STEM}0000.jpg").exists())
        m = P.pack(self.dl, self.dest, STEM, 1, overwrite=True)
        self.assertEqual(m["files"][0]["width"], 20)

    def test_dry_run_creates_nothing(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        m = P.pack(self.dl, self.dest, STEM, 1, dry_run=True)
        self.assertTrue(m["complete"])
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.dest.parent.exists())
        self.assertTrue(Path(self.dl, f"{STEM}0000.jpg").exists())

    def test_first_offset(self):
        for i in (1, 2):
            self.put(f"{STEM}{i:04d}.jpg", fake_jpeg(10, 10))
        self.assertTrue(P.pack(self.dl, self.dest, STEM, 2, first=1)["complete"])

    def test_cli_invalid_dest_no_traceback(self):
        dest = Path(self.tmp.name, "cli2", "Дело")  # "Case"
        dest.mkdir(parents=True)
        Path(dest, f"{STEM}0000.jpg").write_bytes(b"not a jpeg")
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        script = os.path.join(S, "elar_pack.py")
        r = subprocess.run([sys.executable, "-I", script, "--downloads", str(self.dl), "--dest", str(dest),
                            "--stem", STEM, "--count", "1"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("Traceback", r.stderr)
        self.assertTrue(Path(dest, "manifest.json").exists())

    def test_cli_file_system_error_is_one_line(self):
        if os.name != "posix" or os.geteuid() == 0:
            self.skipTest("needs a non-root POSIX user")
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        ro = Path(self.tmp.name, "ro")
        ro.mkdir()
        os.chmod(ro, 0o500)
        try:
            script = os.path.join(S, "elar_pack.py")
            r = subprocess.run([sys.executable, "-I", script, "--downloads", str(self.dl), "--dest", str(ro / "Дело"),  # "Case"
                                "--stem", STEM, "--count", "1"], capture_output=True, text=True)
        finally:
            os.chmod(ro, 0o700)
        self.assertEqual(r.returncode, 2)
        self.assertNotIn("Traceback", r.stderr)
        self.assertIn("error:", r.stderr)

    def test_cli_exit_codes(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        script = os.path.join(S, "elar_pack.py")
        dest = os.path.join(self.tmp.name, "cli", 'Дело: "3"')  # "Case: \"3\"" with reserved characters
        r = subprocess.run([sys.executable, "-I", script, "--downloads", str(self.dl), "--dest", dest,
                            "--stem", STEM, "--count", "2"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertTrue(Path(self.tmp.name, "cli", "Дело_ _3_", "manifest.json").exists())  # sanitized folder name
        r = subprocess.run([sys.executable, "-I", script, "--dest", dest, "--stem", STEM, "--count", "0"],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)

    def test_min_long_accepts_pages_and_spreads(self):
        # ELAR normalizes the long side: a single page and a spread both pass a long-side check,
        # while a short-side check set from the spread would reject the single page.
        self.put(f"{STEM}0000.jpg", fake_jpeg(8192, 6300))   # spread
        self.put(f"{STEM}0001.jpg", fake_jpeg(5000, 8192))   # single page
        self.put(f"{STEM}0002.jpg", fake_jpeg(2500, 4096))   # one level too low
        m = P.pack(self.dl, self.dest, STEM, 3, min_long=6000, dry_run=True)
        self.assertEqual([f["index"] for f in m["files"]], [0, 1])
        self.assertEqual([i["index"] for i in m["invalid"]], [2])
        self.assertIn("long side", m["invalid"][0]["error"])
        m = P.pack(self.dl, self.dest, STEM, 3, min_side=5040, dry_run=True)   # 80% of the spread's short side
        self.assertIn(1, [i["index"] for i in m["invalid"]])

    def test_skipped_existing_reported(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(10, 10))
        Path(self.dest, f"{STEM}0001.jpg").write_bytes(fake_jpeg(10, 10))
        self.put(f"{STEM}0000.jpg", fake_jpeg(20, 20))   # a re-download of a file already packed
        m = P.pack(self.dl, self.dest, STEM, 2)
        self.assertEqual(m["skipped_existing"], [0])
        disk = json.loads(Path(self.dest, "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(disk["skipped_existing"], [0])
        m = P.pack(self.dl, self.dest, STEM, 2, overwrite=True)
        self.assertEqual(m["skipped_existing"], [])
        self.assertEqual(m["files"][0]["width"], 20)

    def test_three_packs_never_install_a_stale_duplicate(self):
        # Pack 1: an old wrong copy and a newer correct browser duplicate of file 0.
        old = Path(self.dl, f"{STEM}0000.jpg")
        old.write_bytes(fake_jpeg(10, 10))
        os.utime(old, (time.time() - 100, time.time() - 100))
        self.put(f"{STEM}0000 (1).jpg", fake_jpeg(20, 20))
        m = P.pack(self.dl, self.dest, STEM, 2)
        self.assertEqual(m["files"][0]["width"], 20)
        self.assertEqual(m["duplicates_set_aside"], [f"{STEM}0000.jpg"])
        self.assertFalse(old.exists())
        self.assertTrue(Path(self.dl, "_duplicates", f"{STEM}0000.jpg").exists())
        # Pack 2: file 1 arrives later.
        self.put(f"{STEM}0001.jpg", fake_jpeg(20, 20))
        m = P.pack(self.dl, self.dest, STEM, 2)
        self.assertTrue(m["complete"])
        # Pack 3 with --overwrite (for a re-downloaded file): the stale copy of file 0 is not picked.
        self.put(f"{STEM}0001.jpg", fake_jpeg(21, 21))
        m = P.pack(self.dl, self.dest, STEM, 2, overwrite=True)
        self.assertEqual([f["width"] for f in m["files"]], [20, 21])
        self.assertEqual(P.jpeg_info(Path(self.dest, f"{STEM}0000.jpg"))["width"], 20)

    def test_overwrite_skips_identical_and_older_copies(self):
        self.dest.mkdir(parents=True)
        packed = Path(self.dest, f"{STEM}0000.jpg")
        packed.write_bytes(fake_jpeg(20, 20))
        older = Path(self.dl, f"{STEM}0000.jpg")
        older.write_bytes(fake_jpeg(10, 10))                       # a stale copy left in the download folder
        os.utime(older, (time.time() - 100, time.time() - 100))
        Path(self.dl, f"{STEM}0001.jpg").write_bytes(fake_jpeg(30, 30))
        Path(self.dest, f"{STEM}0001.jpg").write_bytes(fake_jpeg(30, 30))   # same bytes as the download
        m = P.pack(self.dl, self.dest, STEM, 2, overwrite=True)
        self.assertEqual([f["width"] for f in m["files"]], [20, 30])
        self.assertEqual(m["overwrite_skipped_stale"], [0, 1])
        self.assertEqual(sorted(m["duplicates_set_aside"]), [f"{STEM}0000.jpg", f"{STEM}0001.jpg"])
        self.assertEqual(P.jpeg_info(packed)["width"], 20)
        self.assertEqual(sorted(p.name for p in self.dl.iterdir() if p.is_file()), [])

    def test_overwrite_with_only_a_broken_candidate_is_not_stale(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(20, 20))
        self.put(f"{STEM}0000.jpg", fake_jpeg(30, 30, eoi=False))   # a broken re-download
        m = P.pack(self.dl, self.dest, STEM, 1, overwrite=True)
        self.assertTrue(m["complete"], m)
        self.assertEqual(m["invalid"], [])
        self.assertNotIn("overwrite_skipped_stale", m)
        self.assertEqual([(i["index"], i["name"]) for i in m["invalid_set_aside"]], [(0, f"{STEM}0000.jpg")])
        self.assertIn("EOI", m["invalid_set_aside"][0]["error"])
        self.assertEqual(m["duplicates_set_aside"], [f"{STEM}0000.jpg"])
        self.assertEqual(P.jpeg_info(Path(self.dest, f"{STEM}0000.jpg"))["width"], 20)

    def test_skipped_existing_keeps_its_downloads(self):
        self.dest.mkdir(parents=True)
        Path(self.dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(20, 20))
        self.put(f"{STEM}0000.jpg", fake_jpeg(30, 30))
        self.put(f"{STEM}0000 (1).jpg", fake_jpeg(31, 30))
        m = P.pack(self.dl, self.dest, STEM, 1)
        self.assertEqual(m["skipped_existing"], [0])
        self.assertNotIn("duplicates_set_aside", m)
        self.assertTrue(Path(self.dl, f"{STEM}0000.jpg").exists())
        self.assertTrue(Path(self.dl, f"{STEM}0000 (1).jpg").exists())

    def test_set_aside_never_overwrites(self):
        d = Path(self.dl, "_duplicates")
        d.mkdir()
        Path(d, f"{STEM}0000.jpg").write_bytes(b"older aside")
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10, eoi=False))   # broken
        self.put(f"{STEM}0000 (1).jpg", fake_jpeg(10, 10))
        m = P.pack(self.dl, self.dest, STEM, 1)
        self.assertTrue(m["complete"])
        self.assertEqual(m["duplicates_set_aside"], [f"{STEM}0000 (dup 1).jpg"])
        self.assertEqual(Path(d, f"{STEM}0000.jpg").read_bytes(), b"older aside")
        self.assertEqual(m["invalid"], [])

    def test_dry_run_sets_nothing_aside(self):
        self.put(f"{STEM}0000.jpg", fake_jpeg(10, 10))
        self.put(f"{STEM}0000 (1).jpg", fake_jpeg(11, 10))
        m = P.pack(self.dl, self.dest, STEM, 1, dry_run=True)
        self.assertNotIn("duplicates_set_aside", m)
        self.assertFalse(Path(self.dl, "_duplicates").exists())

    def cli(self, *args):
        script = os.path.join(S, "elar_pack.py")
        return subprocess.run([sys.executable, "-I", script, *args], capture_output=True, text=True)

    def test_cli_prints_skipped_and_unexpected(self):
        dest = Path(self.tmp.name, "cli3", "Case")
        dest.mkdir(parents=True)
        Path(dest, f"{STEM}0000.jpg").write_bytes(fake_jpeg(10, 10))
        self.put(f"{STEM}0000.jpg", fake_jpeg(20, 20))
        self.put(f"{STEM}0005.jpg", fake_jpeg(20, 20))   # outside the declared range
        r = self.cli("--downloads", str(self.dl), "--dest", str(dest), "--stem", STEM, "--count", "1")
        first = json.loads(r.stdout.splitlines()[0])
        self.assertEqual(first["skipped_existing"], [0])
        self.assertEqual(first["unexpected_indices"], [5])
        self.assertIn("--overwrite", r.stdout)

    def test_cli_argument_errors_are_one_line(self):
        for args in ([], ["--dest", "x", "--stem", STEM, "--count", "abc"],
                     ["--dest", "x", "--stem", STEM, "--count", "0"],
                     ["--downloads", str(Path(self.tmp.name, "nope")), "--dest", "x", "--stem", STEM, "--count", "1"]):
            r = self.cli(*args)
            self.assertEqual(r.returncode, 2, args)
            self.assertEqual(len(r.stderr.strip().splitlines()), 1, r.stderr)
            self.assertTrue(r.stderr.startswith("error: "), r.stderr)
            self.assertNotIn("usage:", r.stderr)


if __name__ == "__main__":
    unittest.main()
