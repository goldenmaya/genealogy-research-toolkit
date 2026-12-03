# Changelog

## Unreleased

- Plugin icon (`.claude-plugin/icon.png`, 1024 px; source in `docs/assets/icon-source.svg`): a loupe over a register cell with the pre-reform letter yat.

## 0.3.0 (2026-12-03)

First public release. It includes everything from 0.1.0 and 0.2.0, which were never released separately.

- New skill `yandex-archive`: a Yandex Archive scan downloader (`scripts/yadl.mjs`, Node 22+, no dependencies) with English documentation. Two modes (preview, and `--full` through the viewer's own 1:1 button), two drivers (`--via kimi`, `--via profile`), a manifest with sha256, output split into `images/` and `ocr/`, pacing, and hard stops on 401/403/429, captcha and login. It saves only what the viewer itself loads and makes no requests of its own.
- The separate-profile directory and Chrome path are configurable (`--profile-dir`, `YANDEX_ARCHIVE_PROFILE_DIR`, `CHROME_BIN`, `KIMI_WEBBRIDGE_BIN`) with OS-aware defaults.
- Offline tests with synthetic ids (`node skills/yandex-archive/scripts/test.mjs`).
- `.gitignore` excludes `scans/` and `yadl-out/`.
- README: a disclaimer for the Yandex Archive downloader (no affiliation with Yandex; the license covers the code only, not downloaded material; the user is responsible for complying with the site's terms). LICENSE copyright holder set to goldenmaya.
- The repository is also a plugin marketplace (`.claude-plugin/marketplace.json`, marketplace `goldenmaya`); README has one-line install instructions. `plugin.json` gains `author`, `homepage` and `repository`.

## 0.2.0 (not released separately, part of 0.3.0)

- Added MIT LICENSE.
- Repository and plugin renamed from `archival-htr-toolkit` to `genealogy-research-toolkit`: the scope widens from handwriting to genealogical research in general; scan reading is the first skill.
- README restructured: toolkit overview and skill list first, handwriting skill as its own section.
- Added ROADMAP.md with planned skills and tools (search methodology, evidence templates, integrity checkers, downloaders, orchestration guide, notifications, PDF helpers).
- Review page builder and cost tool deliberately stay inside `skills/handwritten-scan-reading/scripts/` so the plain-skill copy remains self-contained; their move into separate skills is planned (see ROADMAP.md).

## 0.1.0 (not released separately, part of 0.3.0)

- First extraction from a private genealogy project: one skill covering the whole scan-reading cycle, a single in-context reader agent, helper scripts, a generic review page generator, and cost accounting from Claude Code transcripts.
- Review builder: mandatory binding validator (B1-B8), strict Markdown table parser, path-traversal protection, tests.
- Cost script prices per actual model from a dated table; unknown models are reported, never defaulted.
- Agents `scan-reader` (opus) and `scan-reader-inherit` (session model).
