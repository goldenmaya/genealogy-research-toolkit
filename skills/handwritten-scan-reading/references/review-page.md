# The owner's review page

The reader's output is never final. A static page (no server, no account) shows each field next to its zoomed crop and the reading, and the owner decides. Decisions live in a separate layer.

## Build

```
python3 <SCRIPTS>/zoom.py ORIGINAL work/R-001/fields --fields-json work/R-001/out/R-001.json --scale 3 --pad 30 --tones orig
python3 <SCRIPTS>/build_review.py review-data.json --img-dir work/R-001 --out site --source-md work/R-001/out/R-001.md
open site/index.html
```

`site/index.html` embeds its data (opens from `file://`), `site/data.json` is a copy, and the images it refers to are copied next to it. Decisions are stored in the browser (`localStorage`, key from `collection`) and exported with "Export decisions" to `decisions-<collection>.json`; "Import decisions" restores them. Use a new `collection` name for every new review. The page works without any hosting; if you publish it yourself, keep scans private.

## Data schema (`toolkit-review/1`)

Root: `schema` (1), `pageTitle` (2-4 words), `heading`, `base` (commit or version the reading was made on, optional), `collection`, `readerModel` (default model shown on cards), `costNote` (state that prices are API list prices, not a share of a subscription), `ui` (optional overrides of every UI string, see `UI` in the template for the keys; translate the page by supplying them), `statusWords` (optional `{status: [words in another language]}` for the binding validator), `records[]`.

Record: `id`, `tab` (short tab label), `title`, `req` (optional), `sha` (optional SHA-256 of the scan), `model`, `ctx`, `overview {img, caption}`, `crops [{img, caption}]`, `fields[]`, `cost {rows[]}`.

`ctx` is the page context and must be NEUTRAL: `doc` (what document), `entry` (which record), `why` (why it is being read), `question` (the research question stated openly), `notes[]` (caveats about the image or the document). See "Neutral context" below.

Field: `id`, `name`, `group`, `reading`, `status` (`confident|single|disputed|illegible|reference`), `key`, `img` (zoomed crop; mandatory), `kind` (`field|line`), `fids` (source ids of a combined line), `detail` (the reader's note about this field), `memo` (owner or orchestrator reference note, optional), `model` (optional, overrides the record's), `source_row` (mandatory, see below), `note_source_row` (optional extra source of the notes), `cross_refs` (optional list of field ids whose subject the notes may mention).

Cost row: `kind` (`reader|prep|...`), `label`, `model`, `inp`, `cw5m`, `cw1h` (or `cw`), `cr`, `out`, `cost`. The page shows the model of every row; generate rows with `cost_from_transcripts.py --json`.

"Needs your decision" = status other than `confident`/`reference`, or `key: true`. The rest sits in a collapsed block with "Accept all as Correct".

## Owner decisions

| Button | Meaning |
|---|---|
| Correct | the reading is accepted |
| Fix | the owner types the correct value (kept next to the model's reading) |
| Doubt | the field stays open |
| Illegible | recorded as illegible |
| Re-read | queued for another reading at higher zoom |

The exported JSON is the decision layer: `{collection, base, exported_at, decisions:[{rid, fid, fids, field, reading, status, choice, value, comment, model, ts}]}`. Store it as a separate file or section ("decision of <date>, review page") and never overwrite the model's reading: keep both layers. A field is final only after the owner's decision. A reading without a decision is marked "single, no owner decision" and is not recorded as established.

## Binding validator (mandatory, fails the build)

Production lesson: when the reader's tables were parsed loosely, explanatory notes ended up on the wrong fields, and the owner decided while looking at another field's notes. `build_review.py` therefore refuses to build unless each field's reading, status and notes come from that field's own source row. There is no flag to skip it.

Each field carries `source_row`: the verbatim row (or section) of the reader output that it was taken from. Checks:

| ID | Check |
|---|---|
| B1 | `source_row` exists (with `--source-md`: the row is looked up by id in the Markdown, must exist, be unique and well-formed, and equal `source_row` if both are given) |
| B2 | the row contains the field id (all ids of `fids` for a `line`) |
| B3 | every token of `reading` (all alternatives) occurs in the row |
| B4 | the field name occurs in the row |
| B5 | `status` agrees with the status word in the row (a different status word is an error; none found is a warning) |
| B6 | tokens of `detail` and `memo` occur in the row or in `note_source_row` (more than 10% foreign tokens fails) |
| B7 | notes do not mention another field's subject in the same record (allow intended cross-references through `cross_refs`) |
| B8 | field ids are unique, and no two fields share one source row |

Practical rules that follow: one reader row per field; never assemble a field from several rows by position; never parse tables with a loose regular expression; when the build reports a B-error, fix the data, do not weaken the check. `--validate-only` runs the checks without writing. The strict table parser rejects a row whose cell count differs from the header (an unescaped `|`); alternatives `{a|b}` are safe, a literal pipe elsewhere must be written `\|`.

## Neutral context

The page context (`ctx`) states the document, the record and the research question and nothing else. It must not contain the expected reading, a hypothesis, a previous researcher's value, or "the report says X": such text biases the owner towards confirming it. If a previously recorded value must be compared, do it after the owner's decision, in a separate step. The same applies to the reader's input (no expected names or dates).

## Cost block

Every cost row shows its model, because a cheaper model changes both cost and risk. State that prices are API list prices.
