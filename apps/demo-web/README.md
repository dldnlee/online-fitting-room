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

What makes it read as cloth rather than a tube (`topFrame`, `buildShellEdges`, `buildSleeve`, `clothMaterial` in `mannequin.ts`):

- **Drape.** The looser the garment, the more its outline is rounded off (a loose tee does not follow the bust or the waist
  hollow), and the shape is smoothed over height so there is no ripple from ring to ring. A tight size keeps the body's shape.
- **Clearance on slopes.** Where the body's outline is close to horizontal (the top of the shoulder), a sideways offset alone is
  almost no clearance, so the shell also clears the body 0.4 and 0.8 cm above and below each ring.
- **Sleeve.** A round tube that follows the arm, wider on a looser size, closed over the top of the shoulder by a small dome
  instead of a flat cap, so it neither pokes through the shell nor leaves a gap.
- **Edges have thickness.** The hem, the neckline and the cuff turn in by 0.3 cm, so the cloth is not a sheet of paper.
- **Material.** Rough, with a soft sheen at grazing angles; the inside of the cloth is darker than the outside.

The **front and back photos only supply colour and print.** Each panel is wrapped around its half of the shell by arc
length: the point a fraction of the way from the middle of the panel to the side seam gets the photo column the same
fraction of the way from the photo's middle to its edge. That is how the real flat panel wraps round a body, whatever the size.
The photo is scaled so that the width of its body at the hem equals the garment's flat width there, and its height equals
the charted length (`src/garmentImage.ts`, `bakeTexture`).

## The body: a sculpted base, scaled to the sliders

The mannequin is **not a stack of ellipses any more**. `src/bodyModel.ts` builds it from a measured, sculpted human
(`src/bodies/female.json`, `male.json`), and a body with no sex given is a blend of the two.

- **A template is a stack of cross-sections.** Each ring is the body's outline at one height, as 64 radii around a centre
  (about 90 rings for the torso with the neck, 70 for one leg including the foot, 40 for one arm including the straightened hand,
  and about 70 for the head, chin to crown). Rings are closer together where the outline changes fast (shoulders, hands, head).
  The head, hands and feet are sculpted too (slices of the mesh), not ellipsoids. Feet are scaled with the body's height,
  hands with the arm's length, and both blend into the ankle and the wrist.
- **A matte finish.** The body is a plain matte material (roughness 0.82), not glossy; the lighting is soft and the same from all sides.
- **The sliders never reshape a ring, they scale it.** A ring that carries a measurement (chest, waist, hip, shoulder width,
  neck, thigh, upper arm) is scaled so that its perimeter (or width) is exactly the slider value, in cm; the scale blends
  smoothly in between. Heights are warped so that the template's landmarks (crotch, hip, waist, chest, shoulder, neck) land
  where `layoutY` in `bodyGeometry.ts` puts them, which the garment and the zone colours still rely on.
- **The garment hugs the real outline.** The shell takes the convex hull of the body's cross-section at each height (both thighs
  below the crotch), scales it to the charted girth, and stays 0.4 cm off the skin where the garment is tighter. Shell rings sit
  at the body's own ring heights, so it does not cut across a bulge between rings.
- **Tests** (`bodyModel.test.ts`, `garment.test.ts`) check that every girth slider comes out exact for both templates, the blend
  and extreme settings, that no ring has a NaN, and that the shell never falls inside the body.

Where the templates come from: `tools/blender/make_body_template.py` (Blender 5.x with the MPFB add-on) generates a base human
from MPFB / MakeHuman, takes the cross-sections, and writes the JSON; to regenerate, see its docstring. The meshes derive from
MakeHuman's CC0 base assets; the MPFB add-on code itself is GPL-3.0 and none of it ships to the browser, only the JSON. Check the
current licence text of MakeHuman / MPFB before shipping commercially. A reference photo of shop mannequins was used for the
look only; it is not an input to anything.

The look-only details (neck, belly, knee, calf, ankle, wrist) are not sliders yet: they follow the template's own proportions.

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
- No cloth simulation: the shell is a smooth, static shape with a drape rule, not physics. No wrinkles or folds, no collar
  rib or placket (the neckline is an open ring with thickness; a collar printed on the photo shows as colour only).
- The mannequin's hands are a closed mitten, its face is a plain sculpted egg (nose and chin, no features), and it stands in a
  fixed relaxed pose: arms hang straight, legs apart by a fixed gap.
- Two sculpted bodies (a woman's and a man's), scaled: body-fat distribution, posture and muscle do not change beyond what the girth
  sliders do. Legs are brought together from the sculpt's relaxed stance.

## Where AI would plug in

Nothing here calls an AI model. Two steps are meant to be filled by one later, at onboarding a product rather than per shopper:
picking the front and back garment photos from a product page and cutting them out (replaces `prepareRaster`), and
reading the size chart into the `SizeChart` schema the API already takes. Neither changes the shell or the texture.
