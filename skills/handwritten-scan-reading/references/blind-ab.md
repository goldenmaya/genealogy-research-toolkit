# Blind A/B reading (optional protocol)

Not part of the default workflow. Use it only when the owner explicitly asks for two independent readings, for example to validate a cheaper model against a record whose truth is known, or for records of exceptional importance.

## Why it is not the default

Two runs of the same model on the same input make correlated errors: in the pilots, the same wrong digit or class word recurred in both runs and in several prompt variants. Agreement of A and B therefore does not prove correctness. The owner's decision on the review page is the check that actually catches errors; blind A/B adds cost and a different failure profile, not independence.

## Protocol

1. A preparer makes two identical copies of the views under neutral IDs `<ID>-A/` and `<ID>-B/`.
2. A and B are separate reader agents with clean contexts. B never sees A's output. The task contains only the ID, the views and the recording rules (no names, no expected dates, no OCR, no case title).
3. Both outputs are locked (not editable) before comparison.
4. An adjudicator (a third agent, same quality tier as the readers) receives both locked outputs and the views, and decides ONLY by the image. Majority, plausibility, OCR and outside information are not evidence. Output a table per field: literal A, literal B, match, decision by the image, status, crop box, key.
5. Disputed variants are kept, not resolved by choosing the more plausible one.
6. Status "two independent readings" may be given only to fields on which A and B agree AND the adjudicator confirms the image. Everything else is `single` or `disputed`.
7. The result still goes to the review page; the owner has the last word.

## Cost

In the pilots a blind A + B + adjudicator set for one record cost several times a single in-context reader (see `lessons-learned.md`).
