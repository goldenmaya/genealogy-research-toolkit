# Lessons learned

These facts come from pilots on real handwritten church-register style scans (pre-reform Cyrillic, tabular, several scribes). They are anonymised and numerical details are given as ranges. Treat them as hypotheses to re-check on your own material, not as guarantees.

## What was tried

1. One-shot reading with `claude -p`: crops prepared by a script, no tools, no agentic zoom, two independent runs (A and B) of Opus plus an adjudicator. Variants: x2 and x3 enlarged crops, original and contrast tones in different orders, a two-step variant that asked the model to name fields for re-reading and then cut and re-read them, and a variant with drawn line guides.
2. A local open model (`qwen3-vl:8b` through a local runtime) for the reading and for the locate step.
3. A Sonnet agent to draft record bounding boxes.
4. The final method: ONE Opus reader in a normal agent context that reads the whole record and zooms into unclear and key fields by itself, plus the owner's decision on a review page.

## Findings

- **One-shot reading without agentic zoom failed a 5 of 5 acceptance test.** No variant passed on five records, strictly or softly. The cheapest variant that passed everything did not exist; the more elaborate two-step variant was the most expensive and produced the most confident errors.
- **Typical errors were small digits and class words**: misread digits (a 35 read as 75, a 34 as 31) and estate or class words. Both are exactly the fields a human decision depends on, and the model reported them as confident or probable.
- **Soft rules hide failures.** If "probable" counts as "confident" almost every error disappears from the statistics. Count a confident wrong reading as a failure; judge key fields by status, not by tone.
- **Errors are correlated.** Two runs of one model on one input repeated the same wrong digit or word, across prompt variants as well. A second run by the same model is not an independent check. Agreement of A and B does not prove a reading.
- **Local `qwen3-vl:8b` was unusable**: hallucinated names and empty bounding boxes. Do not use a small local model for reading or locating.
- **A Sonnet bounding-box draft needs an eye check.** Boxes can be incomplete or overlap the neighbouring record, so they are only a draft. Always draw the boxes (`draw_boxes.py`) and look.
- **The owner caught errors the model missed.** The review page with a zoomed crop next to every key field is the real quality control.
- **Notes attached to the wrong field.** When the reader's tables were parsed loosely, explanatory notes were attached to neighbouring fields, and the owner decided while looking at another field's notes. Hence the mandatory binding validator (`review-page.md`).
- **Context bias.** Putting expected readings or hypotheses on the page or into the reader's task biases the verdict. Keep the context neutral: document, record, research question.
- **Image limits matter.** The earlier "about 1568 px" guidance is out of date for the high-resolution tier (2576 px, 4784 tokens, `image-limits.md`); the first crops cut the top of the year digits in the heading because the header was clipped. Include the header and the section heading in the crop.
- **A scan can carry its own overlay** (a viewer watermark or a stamp). It is part of the image; do not read it as text.

## Costs (API list prices, order of magnitude)

Prices used: Opus 5.5 at $4 input, $5 cache write (5 minutes), $0.20 cache read, $20 output per million tokens; Sonnet 5.5 at $2, $2.5, $0.10, $10. Long agent contexts are dominated by cache reads.

| Role | Cost per record, approx. |
|---|---|
| One-shot reader (`claude -p`, no tools), one reading | $0.05 to $0.25 (higher with x3 crops and high effort) |
| One-shot pairs A + B, five prompt variants over five records | $0.45 to $2.60 per pair; about $25 for the whole pilot (stopped at a budget cap) |
| Locate draft (Sonnet) | about $0.03 to $0.11 |
| Blind reader agent with zoom (A or B), in context | about $2 to $2.6 |
| Adjudicator with zoom | about $4 |
| Single in-context reader (the final method) | a blind-reader scale cost, about $2 to $2.6, with one reader instead of two plus an adjudicator |

A subscription changes who pays, not these list-price proportions. Measure your own run with `cost_from_transcripts.py`.

## What is validated and what is not

Only the Opus in-context reader with agentic zoom, combined with the owner's decision, reached an acceptable error profile in these pilots, and even there some key fields needed the owner's correction. No cheaper model was shown to be adequate. Before trusting Sonnet, Haiku or any other model for reading:

1. Pick 5 or more records of your own whose true reading you already know, covering digits, dates, personal names and class words.
2. Run the cheaper model through the same pipeline, then compare field by field.
3. Count confident wrong key fields as failures. If there is even one, the model is not ready for unattended use; keep the owner's decision mandatory in any case.

Cheaper models are fine for mechanical stages (file preparation, cropping, grep-style checks, a locate DRAFT that you verify by eye).

## Stop rule

A confident wrong key field (even one the owner later corrected) or two glued neighbouring records: stop scaling up, find the cause, and do not claim achieved metrics.
