# Claude vision limits and crop sizing

An image larger than the limits is silently downscaled before the model sees it, so fine strokes (the difference between a 3 and a 5, or between two letters) can vanish without any warning. Size every crop so that it is NOT downscaled.

## The two tiers

| Tier | Models | Long side | Visual tokens | Token cost of one image |
|---|---|---|---|---|
| Standard | models before the high-resolution tier | 1568 px | about 1568 | roughly w x h / 750 |
| High resolution | Claude 4.7 and later, including Opus 5.5 | 2576 px | 4784 | ceil(w/28) x ceil(h/28) |

A picture is shrunk if its long side exceeds the first limit OR its token count exceeds the second. Check the current numbers in Anthropic's vision documentation when the model generation changes; the scripts take them as arguments (`--max-side`, `--max-tokens`; defaults 2576 and 4784).

## What follows for crops

- A 2576 x 2576 image is 92 x 92 = 8464 tokens, far above 4784. The usable area is about 3.75 megapixels: for example 2576 x 1456 (92 x 52 = 4784 tokens).
- Wide table rows are the common case. A record row of 2400 x 450 px costs 86 x 17 = 1462 tokens and is read at full resolution.
- Cut a record WITH its column header and the section or month heading, and at least one text line of margin above and below. If that exceeds the limits, split with overlap (`crop_views.py` does this) but read a record that sits on a seam whole, in one tile.
- Zoom crops are enlarged (x3 to x4 and more) and must still fit: a 300 x 160 field at x4 is 1200 x 640 = 43 x 23 = 989 tokens. `zoom.py` caps the scale to stay inside the limits.
- The overview (whole scan fitted to the limits) is for structure only. Never read key fields from it.
- Upscaling adds no information but helps the model's attention; its value is in presenting one field at a time, in gray and contrast tones, next to the scribe's other examples of the same sign.

## Cost of images

Each tile is an input of its token count. Cached reads are cheap, so read the whole record once and zoom field by field in the same context rather than re-sending large tiles in new contexts.

## Coordinates

All coordinates in this toolkit are pixels of the ORIGINAL raster: x to the right, y down from the top edge. EXIF orientation is not applied. If a file has a non-trivial orientation tag, the passport warns you; make sure the view you look at is not rotated relative to the raster.
