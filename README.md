# Online Fitting Room

Photo-free virtual fitting: a shopper's body measurements are compared with a product's size chart, and the
result is shown as per-zone fit (tight / fit / loose, in cm), a recommended size, and a colour-coded 3D mannequin.

Built from the business plan *마네핏(ManeFit, 가칭) 사업기획서 v2*. Project name is provisional.

## Layout

| Path | What it is |
|---|---|
| `packages/fit-engine` | Pure TypeScript library: size chart + body girths → ease per zone, verdicts, recommended size, ko/en explanations. Placeholder height/weight → girth estimator. No I/O. |
| `apps/api` | Fit API (Hono + zod). `POST /v1/fit`, `POST /v1/body/estimate`, `GET /v1/samples`, `GET /health`. |
| `apps/demo-web` | Demo site (Vite + Three.js). Sliders drive a placeholder lofted mannequin; results come from the API. |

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

Send `estimate: { heightCm, weightKg, sex }` instead of (or alongside) `body`; explicit `body` zones override the estimate.

## How the engine decides

1. Garment girth = flat width × 2 (`basis: "flat"`, 단면) or the listed girth (`basis: "girth"`).
2. Ease = garment girth − body girth, rounded to 0.1 cm.
3. Verdict per zone from the ease table (category × fabric stretch): below range = tight, inside = fit, above = loose.
4. Size choice = lowest weighted penalty (tight counts 1.5×, loose 1×; zones weighted per category), ties broken by closeness to the middle of the fit range.
5. Status: `good` (all zones fit), `compromise` (mild mismatch), `poor` (a zone is > 4 cm outside its range → no recommendation, `closest` still returned).

Zones are compared only if the category has a rule for them, the body supplies them, and **every** size in the chart lists them.

## Status — read before showing this to anyone

These parts are **placeholders and not validated**; responses carry `easeTable.validated: false` / `model.validated: false`:

- **Ease table** (`packages/fit-engine/src/easeTable.ts`): plausible textbook-style ranges, not reviewed by a pattern maker (패턴사). The plan (부록 E-3) calls for that review and ~100 test cases checked against pattern-maker judgement before any accuracy claim.
- **Height/weight → girth estimator** (`body.ts`): a rough linear heuristic, not fitted to data. The plan names 사이즈코리아 data, whose usage terms are still unchecked.
- **Mannequin** (`apps/demo-web/src/bodyGeometry.ts`): lofted ellipse cross-sections, a stand-in for a calibrated Blender/glTF morph-target model. Slider values map exactly to circumference at the chest/waist/hip/thigh rings (tested), but the body shape itself is crude.
- Sample products/size charts are invented. Only chest/waist/hip/thigh zones exist; shoulder, sleeve and length are not modelled yet.
- The API has no authentication or rate limiting (the enterprise plan needs API keys, SLA, audit logs).

## Next

AI try-on image pipeline, size-chart ingestion (text/image → schema), event logging and return analytics, Cafe24 app, and replacing the placeholder mannequin.
