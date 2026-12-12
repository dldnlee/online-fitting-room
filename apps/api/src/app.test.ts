import { describe, expect, it } from 'vitest';
import { SAMPLE_PRODUCTS } from '@fitting-room/fit-engine';
import { createApp } from './app';

const app = createApp();
const tee = SAMPLE_PRODUCTS.find((p) => p.id === 'basic-tee')!.chart;
const pants = SAMPLE_PRODUCTS.find((p) => p.id === 'wide-denim')!.chart;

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
    expect(json.products.map((p) => p.id)).toEqual(['basic-tee', 'wide-denim', 'knit-dress']);
  });

  it('unknown route returns a JSON 404', async () => {
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(((await res.json()) as any).error.code).toBe('NOT_FOUND');
  });
});

describe('POST /v1/body/estimate', () => {
  it('returns estimated girths', async () => {
    const res = await post('/v1/body/estimate', { heightCm: 160, weightKg: 55, sex: 'female' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(Object.keys(json.measurements).sort()).toEqual(['chest', 'hip', 'thigh', 'waist']);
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
    expect(Object.keys(json.body).sort()).toEqual(['chest', 'hip', 'thigh', 'waist']);
    expect(json.bodyModel.validated).toBe(false);
    expect(json.fit.sizes[0].zones.map((z: any) => z.zone)).toEqual(['waist', 'hip', 'thigh']);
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
