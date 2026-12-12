import type { BodyMeasurements, FitResult, Locale, SampleProduct, Sex, SizeChart } from '@fitting-room/fit-engine';

/** Dev: Vite proxies /api -> http://localhost:8787. Production: set VITE_API_BASE. */
const BASE: string = import.meta.env.VITE_API_BASE ?? '/api';

export interface FitResponse {
  bodySource: 'measured' | 'estimated' | 'mixed';
  body: BodyMeasurements;
  fit: FitResult;
}

export interface EstimateResponse {
  measurements: Required<BodyMeasurements>;
  bmi: number;
  model: { version: string; validated: boolean };
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch {
    throw new ApiRequestError(0, 'NETWORK', 'Cannot reach the Fit API');
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiRequestError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `HTTP ${res.status}`);
  }
  return json as T;
}

const post = <T>(path: string, body: unknown): Promise<T> =>
  request<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const getSamples = async (): Promise<SampleProduct[]> =>
  (await request<{ products: SampleProduct[] }>('/v1/samples')).products;

export const estimateBody = (heightCm: number, weightKg: number, sex: Sex): Promise<EstimateResponse> =>
  post('/v1/body/estimate', { heightCm, weightKg, sex });

export const fit = (body: BodyMeasurements, chart: SizeChart, locale: Locale): Promise<FitResponse> =>
  post('/v1/fit', { body, chart, locale });
