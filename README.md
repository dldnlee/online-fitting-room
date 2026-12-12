# Online Fitting Room

Photo-free virtual fitting: a shopper's body measurements are compared with a product's size chart, and the
result is shown as per-zone fit (tight / fit / loose, in cm), a recommended size, and a colour-coded 3D mannequin.

Built from the business plan *마네핏(ManeFit, 가칭) 사업기획서 v2*. Project name is provisional.

## Layout

| Path | What it is |
|---|---|
| `packages/fit-engine` | Pure TypeScript library: size chart + body measurements → ease per zone, verdicts, recommended size, ko/en explanations. Placeholder height/weight → body estimator. No I/O. |
| `apps/api` | Fit API (Hono + zod). `POST /v1/fit`, `POST /v1/body/estimate`, `GET /v1/samples`, `GET /health`. |
| `apps/demo-web` | Demo site (Vite + Three.js). Sliders drive a placeholder lofted mannequin; results come from the API. |

## Zones and body measurements

| Chart zone | Kind | Compared with body key | Notes |
|---|---|---|---|
| `chest`, `waist`, `hip`, `thigh` | girth | the same key | Chart value is a flat width (×2) or a girth, per `basis` / `basisByZone`. |
| `shoulder` | length | `shoulder` (어깨너비) | Seam to seam vs shoulder point to shoulder point. Tops and dresses. |
| `sleeve` | length | `sleeve` (팔길이, shoulder point to wrist) | Compared **only when the chart sets `sleeveStyle: "long"`**; short sleeves are a style choice. Tops and dresses. |
| `length` (총장) | length | tops: `backLength` (등길이); bottoms: `legLength` (허리-발목) | Partly a style choice, so low weight and a wide tolerance. **Dresses have no length rule.** |

Lengths are always used as listed (never doubled, `basis` does not apply). A zone is compared only when the category has a rule for it, the body supplies the matching key, and **every** size in the chart lists it. In the explanation text, a length verdict reads narrow/wide (shoulder) or short/long (sleeve, length) instead of tight/loose.

## Run it

```bash
npm install
npm run dev:api   # http://localhost:8787
npm run dev:web   # http://localhost:5173  (proxies /api -> :8787)
npm test          # engine + API + demo geometry tests
npm run typecheck
```

Config: `PORT` and `CORS_ORIGIN` (comma-separated) for the API; `API_URL` (dev proxy target) or `VITE_API_BASE` for the web app.

## API example

```bash
curl -s localhost:8787/v1/fit -H 'content-type: application/json' -d '{
  "body": { "chest": 96 },
  "chart": { "category": "top", "stretch": "none", "basis": "flat",
             "sizes": [{"label":"S","chest":49},{"label":"M","chest":52},{"label":"L","chest":55}] },
  "locale": "ko"
}'
# -> fit.recommended "M", fit.explanation "추천: M — 가슴 여유 8cm(핏)"
```

Send `estimate: { heightCm, weightKg, sex }` instead of (or alongside) `body`; explicit `body` keys override the estimate.
`body` accepts `chest`, `waist`, `hip`, `thigh`, `shoulder`, `sleeve`, `backLength`, `legLength` (all cm).

A long-sleeved top using every length zone (the chart needs `sleeveStyle: "long"` for the sleeve to count):

```bash
curl -s localhost:8787/v1/fit -H 'content-type: application/json' -d '{
  "body": { "chest": 96, "shoulder": 44, "sleeve": 50, "backLength": 40 },
  "chart": { "category": "top", "stretch": "none", "basis": "flat", "sleeveStyle": "long",
             "sizes": [{"label":"M","chest":52,"shoulder":42,"sleeve":57,"length":68}] },
  "locale": "ko"
}'
# -> fit.explanation "추천: M — 가슴 여유 8cm(핏), 어깨 1cm 좁음, 소매 4cm 김, 총장 적당 · 일부 부위는 완벽하게 맞지 않아요"
```

## How the engine decides

1. Garment measurement = flat width × 2 (`basis: "flat"`, 단면) or the listed girth (`basis: "girth"`) for girth zones; the listed length as is for shoulder, sleeve and length.
2. Ease = garment measurement − body measurement, rounded to 0.1 cm.
3. Verdict per zone from the ease table (category × fabric stretch): below range = tight (narrow / short), inside = fit, above = loose (wide / long).
4. Size choice = lowest weighted penalty (tight counts 1.5×, loose 1×; zones weighted per category), ties broken by closeness to the middle of the fit range.
5. Status: `good` (all zones fit), `compromise` (mild mismatch), `poor` (a zone is outside its range by more than its severe margin → no recommendation, `closest` still returned). The margin is 4 cm, except sleeve (6 cm) and length (12 cm).

Zones are compared only if the category has a rule for them, the body supplies the matching measurement, and **every** size in the chart lists them (see the table above).

## Status — read before showing this to anyone

These parts are **placeholders and not validated**; responses carry `easeTable.validated: false` / `model.validated: false`:

- **Ease table** (`packages/fit-engine/src/easeTable.ts`): plausible textbook-style ranges, not reviewed by a pattern maker (패턴사). The plan (부록 E-3) calls for that review and ~100 test cases checked against pattern-maker judgement before any accuracy claim. The shoulder, sleeve and length ranges, their weights and their severe margins are the least grounded of all: they are guesses, and the body reference for `length` (back length for tops, leg length for bottoms) is a modelling choice a pattern maker should confirm.
- **Height/weight → body estimator** (`body.ts`): a rough linear heuristic, not fitted to data. The plan names 사이즈코리아 data, whose usage terms are still unchecked. Shoulder, arm, back and leg length are plain proportions of height.
- **Mannequin** (`apps/demo-web/src/bodyGeometry.ts`): lofted ellipse cross-sections, a stand-in for a calibrated Blender/glTF morph-target model. Slider values map exactly to circumference at the chest/waist/hip/thigh rings, to the width of the shoulder ring, to the arm length, and to the waist-to-ankle and neck-to-waist distances (all tested), but the body shape itself is crude. A longer back or leg makes the figure taller than the height field (head and neck are just shifted). Garment length has no colour band, and leg length only changes a verdict for bottoms, since tops compare their length with back length.
- Sample products/size charts are invented. Not modelled: sleeve length of short-sleeved garments, dress length, crotch rise, hem width, and anything beyond the zones above.
- The API has no authentication or rate limiting (the enterprise plan needs API keys, SLA, audit logs).

## Next

AI try-on image pipeline, size-chart ingestion (text/image → schema), event logging and return analytics, Cafe24 app, and replacing the placeholder mannequin.
