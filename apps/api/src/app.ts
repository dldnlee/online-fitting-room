import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import type { ZodType } from 'zod';
import {
  FitError,
  BODY_KEYS,
  SAMPLE_PRODUCTS,
  estimateBody,
  evaluateFit,
  type BodyMeasurements,
  type SizeChart,
} from '@fitting-room/fit-engine';
import { estimateSchema, fitRequestSchema } from './schemas';

export interface AppOptions {
  /** Allowed CORS origin(s). Defaults to '*' (the API is stateless and uses no cookies). */
  corsOrigin?: string | string[];
  /** Max request body size in bytes. */
  maxBodyBytes?: number;
}

class ApiError extends Error {
  constructor(
    readonly status: 400 | 404 | 413 | 500,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

async function readJson<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Request validation failed',
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return parsed.data;
}

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  const maxBodyBytes = options.maxBodyBytes ?? 100 * 1024;

  app.use('*', cors({ origin: options.corsOrigin ?? '*', allowMethods: ['GET', 'POST', 'OPTIONS'] }));

  // Report how long the handler took. The plan's design target for /v1/fit is <= 200 ms.
  app.use('*', async (c, next) => {
    const start = performance.now();
    await next();
    c.header('X-Response-Time', `${(performance.now() - start).toFixed(2)}ms`);
  });

  app.use(
    '/v1/*',
    bodyLimit({
      maxSize: maxBodyBytes,
      onError: (c) => c.json({ error: { code: 'PAYLOAD_TOO_LARGE', message: `Body exceeds ${maxBodyBytes} bytes` } }, 413),
    }),
  );

  app.get('/health', (c) => c.json({ status: 'ok' }));

  app.get('/v1/samples', (c) => c.json({ products: SAMPLE_PRODUCTS }));

  app.post('/v1/body/estimate', async (c) => {
    const input = await readJson(c.req.raw, estimateSchema);
    return c.json(estimateBody(input));
  });

  app.post('/v1/fit', async (c) => {
    const req = await readJson(c.req.raw, fitRequestSchema);

    let body: BodyMeasurements = {};
    let estimated = false;
    let bodyModel: { version: string; validated: boolean } | undefined;
    if (req.estimate) {
      const est = estimateBody(req.estimate);
      body = { ...est.measurements };
      estimated = true;
      bodyModel = est.model;
    }
    let overridden = false;
    for (const key of BODY_KEYS) {
      const v = req.body?.[key];
      if (v !== undefined) {
        body[key] = v;
        overridden = true;
      }
    }

    // zod's inferred type allows `undefined` for optional keys; the engine type is structurally the same.
    const chart = req.chart as SizeChart;
    const fit = evaluateFit(body, chart, { locale: req.locale });

    return c.json({
      bodySource: !estimated ? 'measured' : overridden ? 'mixed' : 'estimated',
      body,
      ...(bodyModel ? { bodyModel } : {}),
      fit,
    });
  });

  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(
        { error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } },
        err.status,
      );
    }
    if (err instanceof FitError) {
      // Domain-level rejection of otherwise well-formed input (e.g. no zones line up).
      return c.json({ error: { code: err.code, message: err.message } }, 400);
    }
    console.error('Unhandled error:', err);
    return c.json({ error: { code: 'INTERNAL', message: 'Internal server error' } }, 500);
  });

  return app;
}
