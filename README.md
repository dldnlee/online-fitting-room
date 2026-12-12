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

Config: `PORT` and `CORS_ORIGIN` (comma-separated) for the API; `API_URL` (dev proxy target) or `VITE_API_BASE` for the web app. API keys and rate limits are configured as described in [API keys and rate limits](#api-keys-and-rate-limits).

## API keys and rate limits

**Authentication is off unless you set `API_KEYS`.** That keeps local development and the demo working with no setup, but it means anyone who can reach the port can call the API. The server prints `Authentication: OFF` at startup as a reminder. Set keys before exposing it.

```bash
# generate a key (24-128 characters of A-Z a-z 0-9 . _ ~ -)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"

API_KEYS="acme=<key1>,demo-site=<key2>" npm run dev:api
curl -s localhost:8787/v1/body/estimate -H "authorization: Bearer <key1>" \
  -H 'content-type: application/json' -d '{"heightCm":165,"weightKg":58}'
```

- **Sending a key:** `Authorization: Bearer <key>` or `X-API-Key: <key>`. If an `Authorization` header is present it is the only one read.
- **What needs one:** `/v1/fit` and `/v1/body/estimate`. `/health` and `/v1/samples` (invented demo charts) stay open. A missing or wrong key gets `401` with `WWW-Authenticate: Bearer`.
- **Bad configuration stops the server** (too-short key, duplicate name, non-numeric limit) instead of starting open or half-protected. Error messages never contain a key.
- Keys are compared as SHA-256 digests in constant time. They live only in the environment: nothing is stored, logged or echoed.

Rate limiting is on by default, per client, in a fixed one-minute window. A client is the API key when a valid one is sent, otherwise the caller's IP address (a wrong key counts against the address, so guessing keys is throttled and cannot lock a real key out).

| Variable | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT_PER_MIN` | 1200 | requests/min per IP, for callers without a valid key |
| `RATE_LIMIT_KEY_PER_MIN` | 6000 | requests/min per API key |
| `RATE_LIMIT` | on | `off` disables limiting |
| `TRUST_PROXY` | `false` | `true` reads the client address from the **last** `X-Forwarded-For` entry |

Responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds); a blocked request gets `429` with `Retry-After`. The defaults are generous because the demo sends a request per slider tick.

Know the limits of this version:

- Counters are **in memory, per process**. With N instances behind a load balancer a client can make up to N times the limit; use a shared store (e.g. Redis) before relying on exact limits.
- Set `TRUST_PROXY=true` only behind exactly one proxy you control that appends the client address. Otherwise a client could choose its own address. Behind a proxy without it, every caller shares the proxy's address and one bucket.
- A key in a browser app is visible to every visitor. The demo therefore runs **without** a key; do not put a key in `apps/demo-web`. Browser integrations need a server-side proxy or per-origin controls, which is not built yet.
- There are no per-key quotas, key rotation or revocation without a restart, and no audit log yet.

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
- API keys and rate limiting exist (see above) but are a first version: static keys from the environment, in-memory counters, no key management, SLA or audit logs, which the enterprise plan calls for. Authentication is off by default.

## Next

AI try-on image pipeline, size-chart ingestion (text/image → schema), event logging and return analytics, Cafe24 app, and replacing the placeholder mannequin.
