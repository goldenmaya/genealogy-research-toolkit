# Changelog

## 0.2.0 (unreleased)

- Added MIT LICENSE.
- Repository and plugin renamed from `archival-htr-toolkit` to `genealogy-research-toolkit`: the scope widens from handwriting to genealogical research in general; scan reading is the first skill.
- README restructured: toolkit overview and skill list first, handwriting skill as its own section.
- Added ROADMAP.md with planned skills and tools (search methodology, evidence templates, integrity checkers, downloaders, orchestration guide, notifications, PDF helpers).
- Review page builder and cost tool deliberately stay inside `skills/handwritten-scan-reading/scripts/` so the plain-skill copy remains self-contained; their move into separate skills is planned (see ROADMAP.md).

## 0.1.0 (unreleased)

- First extraction from a private genealogy project: one skill covering the whole scan-reading cycle, a single in-context reader agent, helper scripts, a generic review page generator, and cost accounting from Claude Code transcripts.
- Review builder: mandatory binding validator (B1-B8), strict Markdown table parser, path-traversal protection, tests.
- Cost script prices per actual model from a dated table; unknown models are reported, never defaulted.
- Agents `scan-reader` (opus) and `scan-reader-inherit` (session model).
