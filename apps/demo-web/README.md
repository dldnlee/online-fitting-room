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
- **A smooth face, like a shop mannequin's.** `src/headSmooth.ts` takes the features off the sculpted head when the templates
  load: each ring keeps only the low harmonics of its outline (the oval, the jaw; no nose, lips or ears), and the rings are
  blurred along the height (no brows or eye sockets). The head keeps its size and shape; the ends are left alone. The face is
  then pulled back (`recedeFace`, `FACE_PULL` = 1.5 cm at the chin, fading to nothing at the brow and 90 degrees to either side),
  so it sticks out less in front of the skull; change that constant to push it further or less.
- **One seamless skin (a Blender mesh drawn by the rings).** What you see is a single welded mesh per sex
  (`public/models/female.glb`, `male.glb`), like a shop mannequin: no seams, matte, a plain egg-shaped head. The rings stay the
  single source of truth (exact-cm girths, regional morphs, the garment all read them); the mesh is only the skin on top of them.
  - *Making it* (`tools/blender/make_skin.py`, Blender 5.x, headless): the default bodies' ring parts are lofted into closed
    meshes, fused with exact Boolean unions (torso, head, both legs, both arms: one closed surface, no non-manifold edges), then
    softened where the parts met (joint bands found by the edges that cross from one part to another), lightly smoothed over the
    whole body, and its shoulders rounded off. Every vertex is then **bound to the ring model**: which part, which ring and
    fraction (`_YIDX`), which angle (`_THIDX`), its share of the ring or its distance outside it (`_SCALE`, `_OFFSET`), and how
    much it is smoothed (`_BAND`); the file is a plain .glb with those as custom attributes.
  - *Driving it* (`src/skin.ts`, pure, no three.js): `fitSkin` puts every vertex back on the live rings (so every slider, regional
    morph and arm swing moves the skin exactly as it moves the rings) and moves it by `rest + smooth(pose - base)`: the move from
    the base body is Laplacian-smoothed over the joint bands (each vertex averages the vertices within 0.9 cm of it in space, not
    only its triangle neighbours: the two rows of a seam are a few millimetres apart), so joints stay soft at any size and the
    default body is the Blender mesh untouched. `smoothNormals` averages the shading normals over the joint bands so no light line shows where parts met.
    Sliders do **not** use Blender shape keys: a shape key could not keep the girths exact or let the garment follow.
  - *Changing it by hand:* open `tools/blender/make_skin.py`'s output in Blender, sculpt it, and re-bind; or change the look
    knobs at the top of the script (`SKIN_SMOOTHING`, `SKIN_SHOULDER_PASSES`, `BAND_CM`, ...). To rebuild:
    `npx tsx tools/export-ring-body.ts <dir>` (writes `female.rings.json`, `male.rings.json` from `SKIN_BASE_PARAMS`), then
    `blender --background --python tools/blender/make_skin.py -- <dir>/female.rings.json apps/demo-web/public/models/female.glb [previewDir]`
    (and the same for male). If the base bodies or ring layout change, rebuild both.
  - *Fallback:* a body with no skin loaded (the file failed to fetch) falls back to the six ring lofts below, which still work.
  - Tests: `skin.test.ts` (closed and connected, binding reproduces the mesh, girth within 1.2 % of the rings on six bodies per
    sex, hanging arms, no stray edges).
- **The ring lofts' joints** (the fallback, and the shell the garment is built from; the six parts are separate meshes, so each
  joint is shaped to disappear):
  - *A thigh wider than the pelvis:* when the thigh is more than `THIGH_SLACK` (0.5 cm) wider than the pelvis' rim (very wide hips
    over very full thighs; the sculpt's own bodies are inside that), the outline would run in under the hip and out again, a ledge
    round the body. The pelvis' sides are then lifted at the rim to the thigh's width, fading out over `THIGH_REACH` (6 cm) upwards
    and before the hip ring (which carries the girth and is never touched), and its sides stop narrowing below the rim
    (`sidesKept`, faded in over 1 cm of excess). Nothing changes for a body the thigh fits, so the skins' base bodies are exact.
    The depth in the sagittal direction is left as it is: the thigh being deeper than the pelvis' rim is how the sculpt is built.
  - *Hips:* each leg's top moves over its last `LEG_BLEND` (6 cm) to the pelvis' own outline (`pelvisHalf`) and, below the
    pelvis' rim, follows the outline's slope for a few more centimetres (`pelvisBelow`), so the hip carries on into the thigh;
    the crotch dome closes only the gap between the thighs (`CROTCH_SPAN`), not the pelvis' front, back or sides.
  - *Shoulders:* the arm's deltoid cap leans in towards the torso as it rises (`CAP_LEAN`), so it closes inside the shoulder
    and no flat shelf of it shows on top.
  - *The chest:* the torso was sliced from the sculpt in two goes that meet at the armpit, and the outline's slope broke there
    (a line round the whole chest). `src/torsoSmooth.ts` blends the rings around that join and thins the fine rings above it.
  - *Shading:* normals are taken from each part's wall only, not its end caps or the hidden rings that sink into the next
    part (`toGeometry` in `mannequin.ts`), so no dark or bright line shows where one part ends on another.
  - Tests: `bodyModel.test.ts` ("the parts are joined"), `torsoSmooth` is covered through the template tests.
- **A matte finish.** The body is a plain matte material (roughness 0.82), not glossy; the lighting is soft and the same from all sides.
- **The girth sliders reshape a region, not the whole ring** (`src/bodyRegions.ts`, like a character creator's bust, belly and
  hip sliders). Each of chest, waist and hip is split into a *region* and the *frame*:
  `ring(y) = frame(y) * base(y) + amount * field(y)`. The bust is measured from the sculpt itself (the ring with its breasts
  taken off is `base`, what stands out of a straight line between the ring under them and the ring above is `field`, kept to the
  front 55-85 degrees of the ring); the belly and the hips are smooth bumps over their own heights and angles (belly: front and
  a little of the sides; hips: sides and seat). A change of a girth goes to the region first (bust 85 % for a woman, 40 % for a
  man; belly 70 / 75 %; hips 75 / 60 %, within the region's limits) and the frame takes up the rest, so **the girth is still
  exact at the ring that carries it** and a bigger bust leaves the back, the ribs, the arms and the neck where they were (the
  arms and the neck follow the frame's chest, not the bust). A bigger bust also hangs lower and reaches higher (the field is
  stretched along the height, never above the shoulder line), so it stays round instead of turning into a cone. Shoulder width,
  neck, thigh and upper arm are still plain scaled rings. Heights are warped so that the template's landmarks (crotch, hip,
  waist, chest, shoulder, neck) land where `layoutY` in `bodyGeometry.ts` puts them, which the garment and the zone colours rely on.
- **Fine shaping** (the "Fine shaping" card; `BodyParams.shape`, each -1..1, 0 = as sculpted): *bust fullness* (how much of the
  chest girth the breasts carry against the ribs and back), *bust drop* (lifted and round to low and hanging), *belly height*
  (where the belly is fullest), *seat* (the hips' girth on the sides against behind). They move girth between parts and never
  change a girth slider's value. **Look-only part girths** (`BodyParams.parts`: upper arm, neck, calf, in cm) are not in any
  size chart, so they do not touch the fit result; until moved they follow the build.
- **The garment hugs the real outline.** The shell takes the convex hull of the body's cross-section at each height (both thighs
  below the crotch), scales it to the charted girth, and stays 0.4 cm off the skin where the garment is tighter. Shell rings sit
  at the body's own ring heights, so it does not cut across a bulge between rings. It has not been re-tuned for the extreme
  regional shapes (a very large bust, a large belly) yet.
- **Tests** (`bodyModel.test.ts`, `bodyRegions.test.ts`, `garment.test.ts`) check that every girth slider comes out exact for
  both templates, the blend and extreme settings (including every fine-shaping control at both ends), that only the slider's
  own region moves (the back does not grow with the bust), that the bust has no shelf at any size, that no ring has a NaN, and
  that the shell never falls inside the body.
Where the templates come from: `tools/blender/make_body_template.py` (Blender 5.x with the MPFB add-on) generates a base human
from MPFB / MakeHuman, takes the cross-sections, and writes the JSON; to regenerate, see its docstring. The meshes derive from
MakeHuman's CC0 base assets; the MPFB add-on code itself is GPL-3.0 and none of it ships to the browser, only the JSON. Check the
current licence text of MakeHuman / MPFB before shipping commercially. A reference photo of shop mannequins was used for the
look only; it is not an input to anything.

The remaining look-only details (knee, ankle, wrist, the glutes apart from the hips, the thigh against the calf's shape) are not
controls yet: they follow the template's own proportions.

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
