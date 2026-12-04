#!/usr/bin/env python3
"""Read-only check of the Chrome download settings the ELAR downloader needs.

Reads the Chrome profile's `Preferences` file (JSON) and prints only:

  * prompt_for_download: true / false / unset ("Ask where to save each file
    before downloading"; unset means Chrome's default, which is off);
  * download_directory: whether a folder is set or the default is used, and
    the expanded path of the effective folder (default ~/Downloads);
  * automatic_downloads for --site: allowed / blocked / ask, and whether that
    comes from a site exception or from the profile default.

Nothing else from the file is printed: Preferences holds personal data
(accounts, history-related settings, site lists). The file is opened
read-only and never written.

Chrome rewrites Preferences itself some time after a setting changes (observed:
up to about 10 to 15 s), so the check reflects the last saved state. Wait 10 to
15 s after the owner changed a setting before re-running it. Settings imposed
by an administrator policy are not in this file and are not seen by this check.

--list-profiles reads Chrome's `Local State` file (next to the profile folders)
read-only and prints only the folder of the profile used last and, per profile
folder, the profile's display name (the `name` field of `profile.info_cache`),
so the name the owner sees in Chrome can be mapped to the folder for --profile.
The last used folder comes from `profile.last_used`; a real Local State may not
have that key (observed: only info_cache, last_active_profiles, metrics,
profile_counts_reported and profiles_order), so the first entry of
`profile.last_active_profiles` is used instead, labelled "(from
last_active_profiles)"; with neither, "unknown" is printed. Nothing else from
that file is printed.

Default locations of the file (profile "Default", override with --profile or
give the file directly with --prefs):
  macOS   ~/Library/Application Support/Google/Chrome/<profile>/Preferences
  Windows %LOCALAPPDATA%\\Google\\Chrome\\User Data\\<profile>\\Preferences
  Linux   ~/.config/google-chrome/<profile>/Preferences

Exit codes: 0 ready (or the profile list printed), 1 something to fix (listed
under "to fix"), 2 Preferences / Local State not found, unreadable or not valid
JSON, or a bad --site (no host, invalid port).

Example:
  python3 -I elar_check_chrome.py --site https://archive.example.org
  python3 -I elar_check_chrome.py --list-profiles
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

SETTING_NAMES = {1: "allowed", 2: "blocked", 3: "ask"}
DEFAULT_PORTS = {"http": 80, "https": 443}


def chrome_data_dir(platform: str | None = None, home: Path | None = None, env: dict | None = None) -> Path:
    """Chrome's user data folder (holds the profile folders and `Local State`)."""
    platform = platform or sys.platform
    home = home if home is not None else Path.home()
    env = env if env is not None else os.environ
    if platform == "darwin":
        return home / "Library" / "Application Support" / "Google" / "Chrome"
    if platform.startswith("win"):
        local = env.get("LOCALAPPDATA") or str(home / "AppData" / "Local")
        return Path(local) / "Google" / "Chrome" / "User Data"
    return home / ".config" / "google-chrome"


def default_prefs_path(profile: str = "Default", platform: str | None = None,
                       home: Path | None = None, env: dict | None = None) -> Path:
    """Path of a Chrome profile's Preferences file for the given platform."""
    return chrome_data_dir(platform, home, env) / profile / "Preferences"


def parse_site(site: str) -> tuple[str, str, int]:
    """Return (scheme, host, port) for an origin, URL or bare host."""
    s = site.strip()
    if "://" not in s:
        s = "https://" + s
    u = urlsplit(s)
    scheme = (u.scheme or "https").lower()
    host = (u.hostname or "").lower().rstrip(".")
    if not host:
        raise ValueError("no host in --site")
    try:
        port = u.port
    except ValueError:
        raise ValueError("invalid port in --site") from None
    return scheme, host, port or DEFAULT_PORTS.get(scheme, 0)


def match_pattern(pattern: str, scheme: str, host: str, port: int):
    """Match the primary part of a Chrome content-settings pattern.

    Supported forms: "*", "host", "[*.]domain", and "*" as the host after a
    scheme (for example "https://*"), with optional "scheme://" and ":port"
    (each may be "*"). Returns a specificity tuple (higher is more specific)
    or None when the pattern does not match.
    """
    p = pattern.split(",", 1)[0].strip().lower()
    if p == "*":
        return (0, 0, 0, 0)
    p_scheme = None
    if "://" in p:
        p_scheme, p = p.split("://", 1)
    p = p.split("/", 1)[0]
    p_port = None
    if ":" in p:
        p, port_s = p.rsplit(":", 1)
        p_port = port_s
    if p_scheme not in (None, "*") and p_scheme != scheme:
        return None
    if p_port is None:
        # A missing port means the scheme's default port when the scheme is
        # given, and any port otherwise.
        if p_scheme in DEFAULT_PORTS and port != DEFAULT_PORTS[p_scheme]:
            return None
    elif p_port != "*":
        if not p_port.isdigit() or int(p_port) != port:
            return None
    if p == "*":   # any host, restricted only by scheme and port
        return (0, 0, 1 if p_scheme not in (None, "*") else 0, 1 if p_port not in (None, "*") else 0)
    wildcard = p.startswith("[*.]")
    domain = p[4:] if wildcard else p
    domain = domain.rstrip(".")
    if wildcard:
        if not (host == domain or host.endswith("." + domain)):
            return None
    elif domain != host:
        return None
    return (0 if wildcard else 1, len(domain),
            1 if p_scheme not in (None, "*") else 0,
            1 if p_port not in (None, "*") else 0)


def automatic_downloads(prefs: dict, site: str) -> tuple[str, str]:
    """Effective automatic-downloads setting for a site: (value, source)."""
    scheme, host, port = parse_site(site)
    profile = prefs.get("profile") if isinstance(prefs.get("profile"), dict) else {}
    exc = ((profile.get("content_settings") or {}).get("exceptions") or {}).get("automatic_downloads") or {}
    best = None
    if isinstance(exc, dict):
        for pat, val in exc.items():
            if not isinstance(val, dict) or not isinstance(pat, str):
                continue
            setting = val.get("setting")
            if setting not in SETTING_NAMES:
                continue
            spec = match_pattern(pat, scheme, host, port)
            if spec is not None and (best is None or spec > best[0]):
                best = (spec, setting)
    if best is not None:
        return SETTING_NAMES[best[1]], "site exception"
    default = (profile.get("default_content_setting_values") or {}).get("automatic_downloads")
    if default in SETTING_NAMES:
        return SETTING_NAMES[default], "profile default"
    return "ask", "Chrome default"


def download_settings(prefs: dict, home: Path | None = None) -> tuple[object, str, Path]:
    """Return (prompt_for_download value or None, 'set'/'default', effective folder)."""
    home = home if home is not None else Path.home()
    dl = prefs.get("download") if isinstance(prefs.get("download"), dict) else {}
    prompt = dl.get("prompt_for_download")
    if not isinstance(prompt, bool):
        prompt = None
    folder = dl.get("default_directory")
    if isinstance(folder, str) and folder.strip():
        return prompt, "set", Path(os.path.expanduser(folder))
    return prompt, "default", home / "Downloads"


def list_profiles(local_state: dict) -> tuple[object, str, list[tuple[str, str]]]:
    """(last used folder or None, where it came from, [(folder, display name), ...]) from Local State.

    The last used folder is profile.last_used, else the first string in
    profile.last_active_profiles (source "last_active_profiles"), else None
    (source ""). Nothing else is read.
    """
    prof = local_state.get("profile") if isinstance(local_state.get("profile"), dict) else {}
    last = prof.get("last_used") if isinstance(prof.get("last_used"), str) and prof.get("last_used") else None
    source = "last_used" if last else ""
    if last is None:
        active = prof.get("last_active_profiles")
        if isinstance(active, list):
            first = next((a for a in active if isinstance(a, str) and a), None)
            if first:
                last, source = first, "last_active_profiles"
    cache = prof.get("info_cache") if isinstance(prof.get("info_cache"), dict) else {}
    out = []
    for folder in sorted(cache):
        info = cache[folder]
        name = info.get("name") if isinstance(info, dict) and isinstance(info.get("name"), str) else ""
        out.append((str(folder), name))
    return last, source, out


def load_prefs(path: Path) -> dict:
    with open(path, "r", encoding="utf-8") as f:  # read-only
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError("not a JSON object")
    return data


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Read-only check of Chrome download settings for the ELAR downloader.")
    ap.add_argument("--profile", default="Default", help='Chrome profile folder name (default "Default", e.g. "Profile 1")')
    ap.add_argument("--prefs", help="path to a Preferences file (overrides --profile)")
    ap.add_argument("--site", help="archive site origin or host, e.g. https://archive.example.org")
    ap.add_argument("--list-profiles", action="store_true",
                    help="print only the profile folders with their display names and the last used folder "
                         "(from Chrome's Local State), then exit")
    ap.add_argument("--local-state", help="path to a Local State file (with --list-profiles; default: Chrome's)")
    a = ap.parse_args(argv)

    if a.list_profiles:
        ls_path = Path(os.path.expanduser(a.local_state)) if a.local_state else chrome_data_dir() / "Local State"
        try:
            data = load_prefs(ls_path)
        except FileNotFoundError:
            print("error: Chrome Local State file not found (is Chrome installed for this user?)")
            return 2
        except (OSError, ValueError, UnicodeDecodeError) as e:
            print(f"error: cannot read Chrome Local State ({type(e).__name__})")
            return 2
        last, source, profiles = list_profiles(data)
        if last is None:
            print("last_used: unknown")
        else:
            print(f"last_used: {last}" + (" (from last_active_profiles)" if source == "last_active_profiles" else ""))
        for folder, name in profiles:
            print(f"profile: {folder} | name: {name}")
        if not profiles:
            print("profiles: none listed")
        return 0

    path = Path(os.path.expanduser(a.prefs)) if a.prefs else default_prefs_path(a.profile)
    try:
        prefs = load_prefs(path)
    except FileNotFoundError:
        print("error: Chrome Preferences file not found (wrong profile? use --profile or --prefs)")
        return 2
    except (OSError, ValueError, UnicodeDecodeError) as e:
        print(f"error: cannot read Chrome Preferences ({type(e).__name__})")
        return 2

    to_fix = []
    prompt, dir_kind, folder = download_settings(prefs)
    prompt_s = "unset" if prompt is None else ("true" if prompt else "false")
    print(f"prompt_for_download: {prompt_s}")
    if prompt is True:
        to_fix.append('turn OFF "Ask where to save each file before downloading" (chrome://settings/downloads)')

    exists = folder.is_dir()
    print(f"download_directory: {dir_kind} -> {folder}" + ("" if exists else " (folder does not exist)"))
    if not exists:
        to_fix.append("the download folder does not exist; choose an existing folder (chrome://settings/downloads)")

    if a.site:
        try:
            value, source = automatic_downloads(prefs, a.site)
        except ValueError as e:
            print(f"error: {e} (expected an origin such as https://archive.example.org)")
            return 2
        _, host, _ = parse_site(a.site)
        print(f"automatic_downloads ({host}): {value} ({source})")
        if value == "blocked":
            to_fix.append("automatic downloads are BLOCKED for this site; set them to Allow "
                          "(chrome://settings/content/automaticDownloads)")
        elif value == "ask":
            to_fix.append("automatic downloads will be ASKED for this site; allow the site in advance "
                          "(chrome://settings/content/automaticDownloads) or press Allow at the prompt")
    else:
        print("automatic_downloads: not checked (no --site)")

    if to_fix:
        print("to fix:")
        for item in to_fix:
            print(f"  - {item}")
        return 1
    print("ready")
    return 0


if __name__ == "__main__":
    sys.exit(main())
