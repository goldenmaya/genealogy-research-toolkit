---
name: handwritten-scan-reading
description: This skill should be used when the user asks to "read a handwritten scan", "transcribe a handwritten record", "read this manuscript page", "read a parish register or archival table", "check a handwritten reading", "prepare crops of a scan for reading", "build a review page for transcriptions", or mentions HTR, paleography, faint or illegible handwriting, misread digits, or per-field uncertainty. Covers the full cycle: scan passport, locating the record, crops with headers, zoomed views, field-level uncertainty, an owner review page and cost accounting.
version: 0.1.0
---

# Handwritten scan reading

Evidence-grade reading of handwritten images with Claude. Not an OCR model: the reading is a visual judgement by a model that zooms into hard places, and the OWNER of the material makes the final decision on each field.

Scripts live in `scripts/` next to this file. Below they are called `<SCRIPTS>`. The orchestrator substitutes the real absolute path before running a command or briefing an agent: plugin install: `${CLAUDE_PLUGIN_ROOT}/skills/handwritten-scan-reading/scripts` (the variable is available to the agent, not necessarily to a user shell); plain skill install: `.claude/skills/handwritten-scan-reading/scripts` (project) or `~/.claude/skills/handwritten-scan-reading/scripts` (user). Never pass the literal text `<SCRIPTS>` to a subagent. Run them with `python3 -I`. Pillow is optional; ImageMagick (`magick`) is the fallback.

## Principles

1. One reader, one context: read the whole record, then zoom into every unclear and key place. A one-shot read of a small view fails on digits and class words.
2. Never fill gaps from expectations, neighbouring records or "what such records say". Unreadable stays unreadable.
3. Uncertainty is recorded per field, never as one global confidence.
4. The reader's output is not final. The owner decides on the review page; the decision is a separate layer.
5. Keep context neutral: no expected names, dates, hypotheses or OCR in the reader's task or on the review page.
6. Do not read from a downscaled image. Crops must fit the vision limits (`references/image-limits.md`).

## Cycle

1. **Acquire and passport.** Obtain the scan by a permitted route. `python3 -I <SCRIPTS>/scan_passport.py scan.jpg --id R-001 --out work/R-001/passport.json` stores SHA-256, size and format; use a neutral ID, keep provenance private. Never modify the original.
2. **Locate the record.** Make the overview with candidate boxes: `draw_boxes.py scan.jpg work/R-001/boxes.jpg --box x,y,w,h ...`. A model-produced box (for example a Sonnet draft) is only a draft: open the image and confirm the box covers the whole record, the signature or witness column and the margins.
3. **Crop.** `crop_views.py scan.jpg work/R-001 --record x,y,w,h --header x,y,w,h --margin 60`. The record crop must include the column header and the section or month heading, with at least one text line of margin. Defaults fit the high-resolution tier (2576 px, 4784 tokens); pass `--max-side 1568 --max-tokens 1568` for older models. The script writes `orig/`, `gray/`, `contrast/` (CLAHE), `overview.jpg`, `manifest.json` (with the SHA-256 and a self-check; `autocheck_all_ok: true` is required).
4. **Read** with the `scan-reader` agent (`agents/scan-reader.md`, Opus, tools Read/Bash/Write; prompt in `references/reader-prompt.md`). It reads the record whole, then MUST zoom every unclear or key field (names, patronymics, surnames, dates, ages, relationships, record number, class words, any digit) with `zoom.py ... --scale 4`, compares orig/gray/contrast, and compares letter and digit shapes with the same scribe's hand elsewhere on the page.
5. **Notation and statuses** per field: `?` one uncertain sign, `{a|b}` alternatives, `[…]` unread stretch; `empty` / `absent` / `illegible`; status `confident` / `single` / `disputed` / `illegible` / `reference`. A key field that was not zoomed cannot be `confident`.
6. **Optional place-name lexicon.** A generic list of local place names may be given to the reader. Never put the owner's family or personal names into it.
7. **Output.** JSON per `references/reader-output-schema.md` (plus the Markdown table twin), with the crop box of each field and the model used.
8. **Review page.** Cut field crops with `zoom.py --fields-json`, then `build_review.py` (mandatory binding validator: every field's reading, status and notes must come from its own source row). Details and schema: `references/review-page.md`.
9. **Owner decision:** Correct / Fix / Doubt / Illegible / Re-read. Export the decisions and keep them as a separate layer next to the model's reading; both layers stay.
10. **Cost.** `cost_from_transcripts.py <session>/subagents --label-from-meta` prices actual tokens per agent and per model.

Optional by explicit request only: blind A/B reading (`references/blind-ab.md`).

## Choosing models

| Stage | Recommended | Notes |
|---|---|---|
| Locate (draft boxes) | Sonnet draft, then YOUR eye check with `draw_boxes.py` | the draft is never trusted without looking |
| Read | Opus, one in-context reader with zoom (`scan-reader`) | the only configuration validated |
| Mechanical (copy, crop, hash, grep) | scripts, or Haiku | no reading judgement involved |
| Review page build | script | deterministic |

Change the reader model by: the `model` parameter when spawning the agent (on an Agent tool call it takes an alias only, `opus|sonnet|haiku|fable`, not a full model ID or `inherit`); using `agents/scan-reader-inherit.md` (session model); or editing `model:` in the agent file (a full model ID such as `claude-opus-5-5`, or `inherit`, is accepted there). Quality caveat: only the Opus in-context reader with zoom was validated. Any cheaper or different model must be re-validated on records whose true reading the owner knows before it is trusted (procedure in `references/lessons-learned.md`). The reader records its model in the output; the review page and cost block show it.

## Common mistakes

Reading a small or downscaled view; trusting a Sonnet bounding box unseen; confident reading of digits without zoom; "OCR agrees, so it is right"; completing a date or name from expectation; joining the neighbouring row; reading the scan's own overlay (watermark, stamp) as text; second run of the same model counted as confirmation; putting expected readings on the review page; decisions applied before the owner decided.

## Resources

- `references/image-limits.md`: vision limits and crop sizing.
- `references/reader-prompt.md`, `references/reader-output-schema.md`: the reader's task and output.
- `references/review-page.md`: page schema, owner decisions, binding validator, neutral context.
- `references/blind-ab.md`: optional two-reader protocol.
- `references/lessons-learned.md`: pilot facts, costs, how to validate another model.
- `examples/synthetic/` in the repository (not part of the skill folder: absent when the skill is copied as a plain skill; get it from the repository): a placeholder scan, reader output and review data; build it to see the page.
- `tests/test_path_safety.py`: path-safety tests.
