"""elar_check_chrome.py tests on synthetic Preferences files (never a real profile).
Run: python3 skills/elar-archive/tests/test_check_chrome.py"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

S = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts")
sys.path.insert(0, S)
import elar_check_chrome as C  # noqa: E402

SCRIPT = os.path.join(S, "elar_check_chrome.py")
SITE = "https://archive.example.org"
SECRET = "private-marker-7f3a"


def prefs(prompt=None, folder=None, exceptions=None, default=None):
    d = {"account_info": [{"email": SECRET + "@example.invalid"}],
         "browser": {"last_known_google_url": SECRET},
         "download": {}, "profile": {"name": SECRET, "content_settings": {"exceptions": {}}}}
    if prompt is not None:
        d["download"]["prompt_for_download"] = prompt
    if folder is not None:
        d["download"]["default_directory"] = folder
    if exceptions is not None:
        d["profile"]["content_settings"]["exceptions"]["automatic_downloads"] = exceptions
        d["profile"]["content_settings"]["exceptions"]["cookies"] = {SECRET + ".example,*": {"setting": 1}}
    if default is not None:
        d["profile"]["default_content_setting_values"] = {"automatic_downloads": default}
    return d


class Run(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.dl = self.dir / "dl"
        self.dl.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def run_check(self, data, *extra, raw=None):
        p = self.dir / "Preferences"
        p.write_text(raw if raw is not None else json.dumps(data), encoding="utf-8")
        before = (hashlib.sha256(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
        r = subprocess.run([sys.executable, "-I", SCRIPT, "--prefs", str(p), *extra],
                           capture_output=True, text=True, timeout=30)
        after = (hashlib.sha256(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
        self.assertEqual(before, after, "Preferences must not be modified")
        self.assertNotIn(SECRET, r.stdout + r.stderr, "nothing else from the file may be printed")
        return r

    def test_ready(self):
        r = self.run_check(prefs(False, str(self.dl), {"https://archive.example.org:443,*": {"setting": 1}}),
                           "--site", SITE)
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("prompt_for_download: false", r.stdout)
        self.assertIn(f"download_directory: set -> {self.dl}", r.stdout)
        self.assertIn("automatic_downloads (archive.example.org): allowed (site exception)", r.stdout)
        self.assertTrue(r.stdout.strip().endswith("ready"))

    def test_prompt_on_and_blocked(self):
        r = self.run_check(prefs(True, str(self.dl), {"[*.]example.org,*": {"setting": 2}}), "--site", SITE)
        self.assertEqual(r.returncode, 1)
        self.assertIn("prompt_for_download: true", r.stdout)
        self.assertIn("blocked (site exception)", r.stdout)
        self.assertIn("to fix:", r.stdout)
        self.assertIn("chrome://settings/downloads", r.stdout)
        self.assertIn("chrome://settings/content/automaticDownloads", r.stdout)

    def test_unset_default_folder_and_ask(self):
        r = self.run_check(prefs(), "--site", "archive.example.org")
        self.assertIn("prompt_for_download: unset", r.stdout)
        self.assertIn("download_directory: default -> ", r.stdout)
        self.assertIn(str(Path.home() / "Downloads"), r.stdout)
        self.assertIn("ask (Chrome default)", r.stdout)
        self.assertEqual(r.returncode, 1)

    def test_profile_default_allows(self):
        r = self.run_check(prefs(False, str(self.dl), default=1), "--site", SITE)
        self.assertIn("allowed (profile default)", r.stdout)
        self.assertEqual(r.returncode, 0)

    def test_no_site_and_missing_folder(self):
        r = self.run_check(prefs(False, str(self.dir / "nope")))
        self.assertIn("automatic_downloads: not checked (no --site)", r.stdout)
        self.assertIn("folder does not exist", r.stdout)
        self.assertEqual(r.returncode, 1)

    def test_bad_json_and_missing_file(self):
        r = self.run_check(None, raw="{not json")
        self.assertEqual(r.returncode, 2)
        r = subprocess.run([sys.executable, "-I", SCRIPT, "--prefs", str(self.dir / "missing")],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 2)
        self.assertIn("not found", r.stdout)


class BadSite(unittest.TestCase):
    def test_bad_port_and_no_host_exit_2(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "Preferences")
            p.write_text(json.dumps(prefs(False, d)), encoding="utf-8")
            r = subprocess.run([sys.executable, "-I", SCRIPT, "--prefs", str(p), "--site", "https://archive.example.org:99999"],
                               capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 2)
            self.assertIn("invalid port", r.stdout)
            self.assertNotIn("no host", r.stdout)
            r = subprocess.run([sys.executable, "-I", SCRIPT, "--prefs", str(p), "--site", "https://"],
                               capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 2)
            self.assertIn("no host", r.stdout)


class Patterns(unittest.TestCase):
    def test_match(self):
        m = C.match_pattern
        self.assertIsNotNone(m("https://a.example.org:443,*", "https", "a.example.org", 443))
        self.assertIsNone(m("https://a.example.org:443,*", "http", "a.example.org", 80))
        self.assertIsNone(m("https://a.example.org,*", "https", "a.example.org", 8443))
        self.assertIsNotNone(m("a.example.org,*", "https", "a.example.org", 8443))
        self.assertIsNotNone(m("[*.]example.org,*", "https", "a.example.org", 443))
        self.assertIsNotNone(m("[*.]example.org,*", "https", "example.org", 443))
        self.assertIsNone(m("[*.]example.org,*", "https", "badexample.org", 443))
        self.assertIsNone(m("other.org", "https", "a.example.org", 443))
        self.assertIsNotNone(m("*,*", "https", "a.example.org", 443))
        # scheme-only patterns: any host of that scheme (default port when no port is given)
        self.assertIsNotNone(m("https://*,*", "https", "a.example.org", 443))
        self.assertIsNone(m("https://*,*", "http", "a.example.org", 80))
        self.assertIsNotNone(m("https://*:*,*", "https", "a.example.org", 8443))
        self.assertIsNone(m("https://*,*", "https", "a.example.org", 8443))

    def test_scheme_only_pattern_less_specific_than_host(self):
        d = prefs(exceptions={"https://*,*": {"setting": 1},
                              "[*.]example.org,*": {"setting": 2}})
        self.assertEqual(C.automatic_downloads(d, SITE), ("blocked", "site exception"))
        self.assertEqual(C.automatic_downloads(d, "https://other.invalid"), ("allowed", "site exception"))

    def test_most_specific_wins(self):
        d = prefs(exceptions={"[*.]example.org,*": {"setting": 2},
                              "https://archive.example.org:443,*": {"setting": 1},
                              "*,*": {"setting": 2}})
        self.assertEqual(C.automatic_downloads(d, SITE), ("allowed", "site exception"))
        self.assertEqual(C.automatic_downloads(d, "https://other.example.org"), ("blocked", "site exception"))

    def test_parse_site(self):
        self.assertEqual(C.parse_site("archive.example.org"), ("https", "archive.example.org", 443))
        self.assertEqual(C.parse_site("http://Archive.Example.org:8080/Pages/x.aspx"),
                         ("http", "archive.example.org", 8080))
        with self.assertRaises(ValueError):
            C.parse_site("https://")
        with self.assertRaisesRegex(ValueError, "port"):
            C.parse_site("https://archive.example.org:99999")
        with self.assertRaisesRegex(ValueError, "port"):
            C.parse_site("https://archive.example.org:abc")

    def test_default_paths(self):
        home = Path("/h")
        self.assertEqual(C.default_prefs_path("Default", "darwin", home, {}),
                         home / "Library/Application Support/Google/Chrome/Default/Preferences")
        self.assertEqual(C.default_prefs_path("Profile 1", "linux", home, {}),
                         home / ".config/google-chrome/Profile 1/Preferences")
        self.assertEqual(C.default_prefs_path("Default", "win32", home, {"LOCALAPPDATA": "/L"}),
                         Path("/L") / "Google/Chrome/User Data/Default/Preferences")



class Profiles(unittest.TestCase):
    """--list-profiles on a synthetic Local State: folder names and display names only."""

    def local_state(self):
        return {"profile": {"last_used": "Profile 1",
                            "info_cache": {"Default": {"name": "Person 1", "user_name": SECRET + "@example.invalid",
                                                       "gaia_name": SECRET},
                                           "Profile 1": {"name": "Archive work", "gaia_id": SECRET}}},
                "os_crypt": {"encrypted_key": SECRET}, "browser": {"last_url": SECRET}}

    def test_list_profiles_pure(self):
        last, source, profiles = C.list_profiles(self.local_state())
        self.assertEqual((last, source), ("Profile 1", "last_used"))
        self.assertEqual(profiles, [("Default", "Person 1"), ("Profile 1", "Archive work")])
        self.assertEqual(C.list_profiles({}), (None, "", []))
        self.assertEqual(C.list_profiles({"profile": {"info_cache": {"X": "bad"}}}), (None, "", [("X", "")]))

    def real_shape(self, active):
        # The keys a real Local State had under "profile": no last_used.
        return {"profile": {"info_cache": {"Default": {"name": "Person 1"}, "Profile 2": {"name": "Archive work"}},
                            "last_active_profiles": active, "metrics": {"next_bucket_index": 3},
                            "profile_counts_reported": "1", "profiles_order": ["Default", "Profile 2"]}}

    def test_without_last_used_falls_back_to_last_active_profiles(self):
        self.assertEqual(C.list_profiles(self.real_shape(["Profile 2", "Default"]))[:2], ("Profile 2", "last_active_profiles"))
        self.assertEqual(C.list_profiles(self.real_shape([]))[:2], (None, ""))
        self.assertEqual(C.list_profiles(self.real_shape("bad"))[:2], (None, ""))
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "Local State")
            for active, line in ((["Profile 2"], "last_used: Profile 2 (from last_active_profiles)"),
                                 ([], "last_used: unknown")):
                p.write_text(json.dumps(self.real_shape(active)), encoding="utf-8")
                r = subprocess.run([sys.executable, "-I", SCRIPT, "--list-profiles", "--local-state", str(p)],
                                   capture_output=True, text=True, timeout=30)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual(r.stdout.splitlines()[0], line)
                self.assertEqual(r.stdout.splitlines()[1:], ["profile: Default | name: Person 1",
                                                             "profile: Profile 2 | name: Archive work"])

    def test_cli_prints_only_folders_and_names_and_never_writes(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "Local State")
            p.write_text(json.dumps(self.local_state()), encoding="utf-8")
            before = (hashlib.sha256(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
            r = subprocess.run([sys.executable, "-I", SCRIPT, "--list-profiles", "--local-state", str(p)],
                               capture_output=True, text=True, timeout=30)
            self.assertEqual(before, (hashlib.sha256(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.splitlines(), ["last_used: Profile 1", "profile: Default | name: Person 1",
                                                 "profile: Profile 1 | name: Archive work"])
        self.assertNotIn(SECRET, r.stdout + r.stderr)

    def test_cli_missing_or_bad_local_state(self):
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, "-I", SCRIPT, "--list-profiles", "--local-state", str(Path(d, "nope"))],
                               capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 2)
            bad = Path(d, "Local State")
            bad.write_text("{not json", encoding="utf-8")
            r = subprocess.run([sys.executable, "-I", SCRIPT, "--list-profiles", "--local-state", str(bad)],
                               capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 2)
            self.assertNotIn("Traceback", r.stderr)

    def test_data_dir(self):
        home = Path("/h")
        self.assertEqual(C.chrome_data_dir("darwin", home, {}), home / "Library/Application Support/Google/Chrome")


if __name__ == "__main__":
    unittest.main()
