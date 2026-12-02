# Workflow

```
 scan file ──► passport (sha256, size, format)               scan_passport.py
     │
     ▼
 locate record ──► boxes drawn on overview ──► EYE CHECK     draw_boxes.py   (a model draft is only a draft)
     │
     ▼
 crop: record + column header + section heading + margin     crop_views.py  ──► orig / gray / contrast / manifest.json
     │
     ▼
 ONE in-context reader (scan-reader, Opus)
   read whole record ──► zoom x3-x4+ every unclear/key field  zoom.py
   compare with the scribe's other letters and digits
     │
     ▼
 reader output: JSON + Markdown table, per-field status, crop boxes, model
     │
     ▼
 field crops (zoom.py --fields-json) ──► build_review.py      binding validator FAILS the build on mis-bound rows
     │
     ▼
 OWNER decides each field: Correct / Fix / Doubt / Illegible / Re-read
     │
     ▼
 decisions exported as a separate layer (model reading is kept)
     │
     ▼
 cost accounting from transcripts                            cost_from_transcripts.py
```

## Roles

| Role | Who | Notes |
|---|---|---|
| Orchestrator | the main Claude Code session | prepares views, spawns the reader, builds the page, never decides fields |
| Locate draft | optional Sonnet agent | output checked by eye |
| Reader | `scan-reader` (Opus) | one reader, whole record, mandatory zoom |
| Owner | a human | final word on every field |

## Step by step

1. Create a working folder outside version control, for example `work/R-001/` (the repository ignores `work/`).
2. `python3 -I <SCRIPTS>/scan_passport.py scan.jpg --id R-001 --out work/R-001/passport.json`
3. Find the record on the scan: look at `overview` or ask a model for a draft, then `draw_boxes.py scan.jpg work/R-001/boxes.jpg --box x,y,w,h --box x,y,w,h` and look at it. Fix the boxes until the record, its header and its signature column are inside.
4. `python3 -I <SCRIPTS>/crop_views.py scan.jpg work/R-001 --record x,y,w,h --header x,y,w,h --margin 60`
5. Spawn `scan-reader` on `work/R-001` (see the reader prompt). It zooms itself.
6. Review output: `work/R-001/out/R-001.json` and `.md`.
7. `python3 -I <SCRIPTS>/zoom.py scan.jpg work/R-001/fields --fields-json work/R-001/out/R-001.json --scale 3 --pad 30 --tones orig`
8. Compose `review-data.json` (schema in `skills/handwritten-scan-reading/references/review-page.md`); each field keeps its verbatim `source_row`.
9. `python3 -I <SCRIPTS>/build_review.py review-data.json --img-dir work/R-001 --out site --source-md work/R-001/out/R-001.md`; open `site/index.html`.
10. The owner decides; export decisions; store them as a separate file.
11. `python3 -I <SCRIPTS>/cost_from_transcripts.py ~/.claude/projects/<project-dir>/<session-id>/subagents --label-from-meta`

## Models per stage

See "Choosing models" in `skills/handwritten-scan-reading/SKILL.md`. Scripts in this toolkit do not call any model; the model is chosen where the reader agent is spawned (parameter, `scan-reader-inherit`, or the frontmatter).

## When something fails

- `crop_views.py` self-check fails: the written tile differs from the original; do not read, find the cause (disk, orientation, backend).
- `build_review.py` reports a B-error: a field's row, status or notes are mis-bound. Fix the data, never the validator.
- The reader reports `INPUT CONTAMINATED`: clean the task or the file names and restart.
