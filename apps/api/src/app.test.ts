import { describe, expect, it } from 'vitest';
import { SAMPLE_PRODUCTS } from '@fitting-room/fit-engine';
import { createApp } from './app';

const app = createApp();
const tee = SAMPLE_PRODUCTS.find((p) => p.id === 'basic-tee')!.chart;
const pants = SAMPLE_PRODUCTS.find((p) => p.id === 'wide-denim')!.chart;
const shirt = SAMPLE_PRODUCTS.find((p) => p.id === 'classic-shirt')!.chart;

const ALL_BODY_KEYS = ['backLength', 'chest', 'hip', 'legLength', 'shoulder', 'sleeve', 'thigh', 'waist'];

const post = (path: string, body: unknown, a = app) =>
  a.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('GET /health, /v1/samples', () => {
  it('health', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('samples', async () => {
    const res = await app.request('/v1/samples');
    const json = (await res.json()) as { products: Array<{ id: string }> };
    expect(json.products.map((p) => p.id)).toEqual(['basic-tee', 'wide-denim', 'knit-dress', 'classic-shirt', 'stripe-longsleeve']);
  });

  it('unknown route returns a JSON 404', async () => {
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error.code).toBe('NOT_FOUND');
  });
});

describe('POST /v1/body/estimate', () => {
  it('returns estimated girths and lengths', async () => {
    const res = await post('/v1/body/estimate', { heightCm: 160, weightKg: 55, sex: 'female' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(Object.keys(json.measurements).sort()).toEqual(ALL_BODY_KEYS);
    expect(json.model.validated).toBe(false);
  });

  it('rejects out-of-range input', async () => {
    const res = await post('/v1/body/estimate', { heightCm: 50, weightKg: 55 });
    expect(res.status).toBe(400);
    const json = (await res.json()) as any;
    expect(json.error.code).toBe('VALIDATION_ERROR');
    expect(json.error.details[0].path).toBe('heightCm');
  });

  it('rejects invalid JSON', async () => {
    const res = await post('/v1/body/estimate', '{not json');
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('INVALID_JSON');
  });
});

describe('POST /v1/fit', () => {
  it('measured body -> recommendation (ko by default)', async () => {
    const res = await post('/v1/fit', { body: { chest: 96 }, chart: tee });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.bodySource).toBe('measured');
    expect(json.fit.recommended).toBe('M');
    expect(json.fit.status).toBe('good');
    expect(json.fit.explanation).toBe('추천: M — 가슴 여유 8cm(핏)');
    expect(json.fit.easeTable.validated).toBe(false);
  });

  it('locale en', async () => {
    const res = await post('/v1/fit', { body: { chest: 96 }, chart: tee, locale: 'en' });
    expect(((await res.json()) as any).fit.explanation).toBe('Recommended: M — chest +8cm (fit)');
  });

  it('height/weight only -> estimated body', async () => {
    const res = await post('/v1/fit', { estimate: { heightCm: 165, weightKg: 58, sex: 'female' }, chart: pants });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.bodySource).toBe('estimated');
    expect(Object.keys(json.body).sort()).toEqual(ALL_BODY_KEYS);
    expect(json.bodyModel.validated).toBe(false);
    expect(json.fit.sizes[0].zones.map((z: any) => z.zone)).toEqual(['waist', 'hip', 'thigh', 'length']);
  });

  it('shoulder, sleeve and length: measured lengths -> per-zone results', async () => {
    const res = await post('/v1/fit', {
      body: { chest: 96, shoulder: 40, sleeve: 54, backLength: 40 },
      chart: shirt,
      locale: 'en',
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.bodySource).toBe('measured');
    expect(json.fit.recommended).toBe('M');
    const zones = json.fit.sizes.find((s: any) => s.label === 'M').zones;
    expect(zones.map((z: any) => [z.zone, z.kind, z.bodyKey])).toEqual([
      ['chest', 'girth', 'chest'],
      ['shoulder', 'linear', 'shoulder'],
      ['sleeve', 'linear', 'sleeve'],
      ['length', 'linear', 'backLength'],
    ]);
    expect(json.fit.explanation).toBe('Recommended: M — chest +8cm (fit), shoulder OK, sleeve OK, length OK');
    expect(json.fit.easeTable.version).toBe('placeholder-0.2');
  });

  it('a bottom compares its length with legLength', async () => {
    const res = await post('/v1/fit', { body: { waist: 74, hip: 98, thigh: 56, legLength: 96 }, chart: pants });
    const json = (await res.json()) as any;
    const length = json.fit.sizes.find((s: any) => s.label === 'M').zones.find((z: any) => z.zone === 'length');
    expect(length).toMatchObject({ bodyKey: 'legLength', bodyGirth: 96, garmentGirth: 100, ease: 4, verdict: 'fit' });
  });

  it('sleeves are only compared when the chart says sleeveStyle: long', async () => {
    const body = { chest: 96, sleeve: 54 };
    const long = (await (await post('/v1/fit', { body, chart: shirt })).json()) as any;
    expect(long.fit.sizes[0].zones.map((z: any) => z.zone)).toEqual(['chest', 'sleeve']);
    const short = (await (await post('/v1/fit', { body, chart: { ...shirt, sleeveStyle: 'short' } })).json()) as any;
    expect(short.fit.sizes[0].zones.map((z: any) => z.zone)).toEqual(['chest']);
  });

  it('explicit lengths override the estimate (mixed)', async () => {
    const res = await post('/v1/fit', {
      estimate: { heightCm: 165, weightKg: 58, sex: 'female' },
      body: { legLength: 110 },
      chart: pants,
    });
    const json = (await res.json()) as any;
    expect(json.bodySource).toBe('mixed');
    expect(json.body.legLength).toBe(110);
    expect(json.body.backLength).toBeLessThan(60); // estimated, not overridden
  });

  it('explicit body zones override the estimate (mixed)', async () => {
    const res = await post('/v1/fit', {
      estimate: { heightCm: 165, weightKg: 58, sex: 'female' },
      body: { waist: 90 },
      chart: pants,
    });
    const json = (await res.json()) as any;
    expect(json.bodySource).toBe('mixed');
    expect(json.body.waist).toBe(90);
    expect(json.body.hip).not.toBe(90);
  });

  it.each([
    ['neither body nor estimate', { chart: tee }],
    ['empty body and no estimate', { body: {}, chart: tee }],
    ['unknown top-level key', { body: { chest: 96 }, chart: tee, extra: 1 }],
    ['unknown body key', { body: { chest: 96, shoe: 42 }, chart: tee }],
    ['body value out of range', { body: { chest: 5 }, chart: tee }],
    ['shoulder out of range', { body: { chest: 96, shoulder: 5 }, chart: tee }],
    ['sleeve out of range', { body: { chest: 96, sleeve: 300 }, chart: shirt }],
    ['backLength out of range', { body: { chest: 96, backLength: 5 }, chart: tee }],
    ['legLength out of range', { body: { waist: 74, legLength: 400 }, chart: pants }],
    ['basisByZone for a length zone', { body: { chest: 96 }, chart: { ...tee, basisByZone: { shoulder: 'girth' } } }],
    ['bad sleeveStyle', { body: { chest: 96 }, chart: { ...shirt, sleeveStyle: 'three-quarter' } }],
    ['chart length is not a number', { body: { chest: 96 }, chart: { ...tee, sizes: [{ label: 'M', chest: 52, length: 'long' }] } }],
    ['bad category', { body: { chest: 96 }, chart: { ...tee, category: 'hat' } }],
    ['no sizes', { body: { chest: 96 }, chart: { ...tee, sizes: [] } }],
    [
      'too many sizes',
      { body: { chest: 96 }, chart: { ...tee, sizes: Array.from({ length: 31 }, (_, i) => ({ label: `S${i}`, chest: 50 })) } },
    ],
    ['bad locale', { body: { chest: 96 }, chart: tee, locale: 'fr' }],
  ])('400 VALIDATION_ERROR: %s', async (_name, payload) => {
    const res = await post('/v1/fit', payload);
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('VALIDATION_ERROR');
  });

  it('400 NO_COMPARABLE_ZONES when body and chart share no zone', async () => {
    const res = await post('/v1/fit', { body: { chest: 96 }, chart: pants });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('NO_COMPARABLE_ZONES');
  });

  it('400 INVALID_CHART for duplicate size labels (domain-level check)', async () => {
    const chart = { ...tee, sizes: [{ label: 'M', chest: 52 }, { label: 'M', chest: 54 }] };
    const res = await post('/v1/fit', { body: { chest: 96 }, chart });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('INVALID_CHART');
  });

  it('413 when the body exceeds the limit', async () => {
    const small = createApp({ maxBodyBytes: 100 });
    const res = await post('/v1/fit', { body: { chest: 96 }, chart: tee }, small);
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('is fast (design target <= 200 ms)', async () => {
    const res = await post('/v1/fit', { body: { chest: 96 }, chart: tee });
    const ms = parseFloat(res.headers.get('x-response-time')!);
    expect(ms).toBeLessThan(200);
  });
});

describe('headers', () => {
  it('CORS preflight is allowed', async () => {
    const res = await app.request('/v1/fit', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('CORS origin can be restricted', async () => {
    const restricted = createApp({ corsOrigin: 'https://shop.example' });
    const res = await restricted.request('/health', { headers: { origin: 'https://shop.example' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('https://shop.example');
  });

  it('sets X-Response-Time', async () => {
    const res = await app.request('/health');
    expect(res.headers.get('x-response-time')).toMatch(/^\d+\.\d+ms$/);
  });
});
