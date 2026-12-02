# Reader output (schema `toolkit-reader/1`)

One JSON document per record, plus the same fields as a Markdown table. Each field's row carries only that field's own values; this is what makes the binding validator of the review page possible.

```json
{
  "schema": "toolkit-reader/1",
  "id": "R-001",
  "model": "claude-opus-5-5",
  "time": "2026-12-02T10:00:00Z",
  "original_sha256": "<from manifest.json>",
  "views_read": ["overview.jpg", "record-x40-y590-w2420-h420.jpg", "zoom: f03 x4 orig+gray+contrast"],
  "structure": {"columns": ["1: record no.", "2: date", "3: ..."],
                "record_box": [40, 590, 2420, 420], "header_and_heading_included": true,
                "boundary_doubts": ""},
  "fields": [
    {"id": "f01", "name": "Record number", "group": "record",
     "literal": "12", "normalized": "12", "status": "confident", "key": true,
     "crop": [70, 210, 120, 60], "kind": "field", "zoomed": "x4 gray", "note": ""},
    {"id": "f04", "name": "Age", "group": "person",
     "literal": "{3|2}5", "normalized": null, "status": "disputed", "key": true,
     "crop": [770, 210, 100, 60], "kind": "field", "zoomed": "x4 orig/gray/contrast",
     "note": "top of the first digit open; compared with the 3 of the date column"}
  ],
  "image_limits": "faded ink at the right margin",
  "contamination": null
}
```

## Field properties

| Property | Meaning |
|---|---|
| `id` | `f01`, `f02`, ... unique per record; appears in the Markdown row too |
| `name`, `group` | column or subject label (what the field IS), person or part of the record |
| `literal` | what is written, sign by sign (old orthography kept); uncertainty marks allowed |
| `normalized` | modern or expanded form, or null |
| `status` | `confident`, `single`, `disputed`, `illegible`, `reference` |
| `key` | true for names, patronymics, surnames, relationships, ages, dates, numbers, class/status words |
| `crop` | `[x, y, w, h]` of the field in ORIGINAL pixels (used by `zoom.py --fields-json`) |
| `kind` | `field` or `line` (a list written on one line, e.g. sponsors: one card; list the source ids in `fids`) |
| `zoomed` | what zoom the reader actually looked at; empty means not zoomed (then status cannot be `confident` for a key field) |
| `note` | reader's explanation about THIS field only |
| `model` (optional) | model that produced this field, when it differs from the document-level `model` |

## Statuses

- `confident`: clear on the zoomed original; no plausible alternative.
- `single`: one reading, not independently confirmed; plausible alternatives exist or the hand is unusual.
- `disputed`: two or more live readings, written with `{a|b}`.
- `illegible`: cannot be read; stays illegible. Do not replace it with a guess.
- `reference`: not read from the image (for example a printed form text or an outside note); never raises the status of a handwritten field.

## Markdown table twin

```
| id | name | group | literal | status | key | crop x,y,w,h | zoomed | note |
|---|---|---|---|---|---|---|---|---|
| f01 | Record number | record | 12 | confident | yes | 70,210,120,60 | x4 | |
| f04 | Age | person | {3|2}5 | disputed | yes | 770,210,100,60 | x4 | top of the first digit open |
```

`{a|b}` alternatives may contain a pipe; the strict table parser of `build_review.py --source-md` does not split inside braces. The first cell is the field id and must be unique across the file.

## Assembling review data

The review page's field is `{id, name, group, reading (= literal), status, key, img, kind, fids, detail (= note), model, source_row}`. Generate the `img` crops from the original with `zoom.py --fields-json reader.json --tones orig`, and set `source_row` to the verbatim Markdown row of the same field, or let `build_review.py --source-md reader.md` look it up by id. See `review-page.md`.
