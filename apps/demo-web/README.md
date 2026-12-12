# Demo site: garment on the mannequin (prototype)

Pick a top and a size and the mannequin wears it, so the shopper sees how it would look on their body: how
long it is, how loose, how far the sleeves reach. Tops only for now (a bottom or a dress shows no garment).
No photo of the shopper is involved; the body is the slider-driven mannequin.

## How it is built

The garment is **a shell built from the size chart, not a photo pasted on the body**. `src/garment.ts`:

| Chart value | What it sets |
| --- | --- |
| `chest` (and `waist`, `hip` if listed) | circumference of the shell at that height; a flat width is doubled, `basis` / `basisByZone` as in the fit engine. If waist or hip are not listed the garment hangs straight |
| `shoulder` | width of the shell at the shoulders, seam to seam |
| `length` | the hem hangs this far below the base of the neck (the same reference as the engine's back length) |
| `sleeve` | long-sleeved charts only: the cuff is this far from the shoulder seam. Otherwise a short sleeve |

So a loose size looks loose and a long sleeve looks long, consistent with the verdicts from the fit engine. Where the garment
would be tighter than the body, the shell hugs the body (0.4 cm off the skin) instead of cutting into it.

The **front and back photos only supply colour and print.** Each panel is wrapped around its half of the shell by arc
length: the point a fraction of the way from the middle of the panel to the side seam gets the photo column the same
fraction of the way from the photo's middle to its edge. That is how the real flat panel wraps round a body, whatever the size.
The photo is scaled so that the width of its body at the hem equals the garment's flat width there, and its height equals
the charted length (`src/garmentImage.ts`, `bakeTexture`).

## Assumptions (not in any size chart)

Short-sleeve length (32% of the arm), sleeve width (follows the arm, wider when the chest is looser, capped), fabric thickness
(0.4 cm), the default length when a chart has none (back length + 26 cm), and a hem that is never lower than 40% of body
height (lower, the legs would poke through). They are constants at the top of `garment.ts`.

## Photos

Upload a front and a back photo, or use the drawn sample garments. Best: the garment laid flat (or on a ghost mannequin), front
and back, on a plain background that differs from the garment's colour, or a PNG with a transparent background.

`src/imageCutout.ts` cuts the garment out by flood-filling from the border: **a placeholder for a real segmentation step**. It fails when the
garment is the colour of its background (a white shirt on white) and says so instead of guessing. Photos worn on a model
do not work: the panel would have the model's body and perspective in it.

## Known limits

- Tops only. Bottoms need legs (the shell would be two tubes) and a waist reference; dresses need both.
- The print does not continue onto the sleeves: they are the garment's main colour (the median of the photo).
- No cloth: the shell is a smooth tube. No wrinkles, no drape, no collar or placket, an open hem.
- Only as good as the mannequin, which is still the placeholder lofted body.

## Where AI would plug in

Nothing here calls an AI model. Two steps are meant to be filled by one later, at onboarding a product rather than per shopper:
picking the front and back garment photos from a product page and cutting them out (replaces `prepareRaster`), and
reading the size chart into the `SizeChart` schema the API already takes. Neither changes the shell or the texture.
