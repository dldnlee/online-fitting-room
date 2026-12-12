import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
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
import { createAuthenticator, extractApiKey, type ApiKeyConfig } from './auth';
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimitOptions } from './rateLimit';
import { estimateSchema, fitRequestSchema } from './schemas';

export interface AppOptions {
  /** Allowed CORS origin(s). Defaults to '*' (the API is stateless and uses no cookies). */
  corsOrigin?: string | string[];
  /** Max request body size in bytes. */
  maxBodyBytes?: number;
  /**
   * API keys. When given, /v1/fit and /v1/body/estimate need `Authorization: Bearer <key>` (or `X-API-Key`).
   * When empty or omitted, authentication is OFF and the API is open: fine for local development only.
   */
  apiKeys?: readonly ApiKeyConfig[];
  /** Per-client request limits (on by default, with generous limits). `false` turns them off. */
  rateLimit?: RateLimitOptions | false;
  /**
   * Take the client address from the last X-Forwarded-For entry instead of the socket. Only set this behind
   * exactly one proxy you control that appends to the header; otherwise clients could pick their own address.
   */
  trustProxy?: boolean;
  /** Clock in ms, for tests. */
  now?: () => number;
}

/** Routes that stay open when API keys are configured (the demo's invented sample charts). */
const PUBLIC_V1_PATHS = new Set(['/v1/samples']);

function clientAddress(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
    if (forwarded) return forwarded.slice(0, 64);
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown'; // no socket (e.g. app.request() in tests)
  }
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
  const authenticate = options.apiKeys && options.apiKeys.length > 0 ? createAuthenticator(options.apiKeys) : null;
  const trustProxy = options.trustProxy ?? false;

  // Field by field with `??`: a spread would let an explicit `undefined` wipe out a default and block everyone.
  const rl = options.rateLimit || {};
  const limits = {
    windowMs: rl.windowMs ?? DEFAULT_RATE_LIMITS.windowMs,
    anonymous: rl.anonymous ?? DEFAULT_RATE_LIMITS.anonymous,
    authenticated: rl.authenticated ?? DEFAULT_RATE_LIMITS.authenticated,
    maxClients: rl.maxClients ?? DEFAULT_RATE_LIMITS.maxClients,
  };
  const limiter =
    options.rateLimit === false ? null : new RateLimiter(limits.windowMs, limits.maxClients, options.now ?? Date.now);

  app.use(
    '*',
    cors({
      origin: options.corsOrigin ?? '*',
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      exposeHeaders: ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'],
    }),
  );

  // Report how long the handler took. The plan's design target for /v1/fit is <= 200 ms.
  app.use('*', async (c, next) => {
    const start = performance.now();
    await next();
    c.header('X-Response-Time', `${(performance.now() - start).toFixed(2)}ms`);
  });

  // Who is calling, how often, and are they allowed? Runs before the body limit so a rejected caller never
  // makes the server read its body.
  app.use('/v1/*', async (c, next) => {
    const owner = authenticate ? authenticate(extractApiKey(c.req.raw.headers)) : null;
    // A valid key is counted per key; everyone else per address, including callers that sent a wrong key,
    // so guessing keys is throttled like any other traffic.
    const clientId = owner !== null ? `key:${owner}` : `ip:${clientAddress(c, trustProxy)}`;

    if (limiter) {
      const decision = limiter.hit(clientId, owner !== null ? limits.authenticated : limits.anonymous);
      c.header('RateLimit-Limit', String(decision.limit));
      c.header('RateLimit-Remaining', String(decision.remaining));
      c.header('RateLimit-Reset', String(decision.resetSeconds));
      if (!decision.allowed) {
        c.header('Retry-After', String(decision.resetSeconds));
        return c.json(
          { error: { code: 'RATE_LIMITED', message: `Too many requests. Retry in ${decision.resetSeconds}s` } },
          429,
        );
      }
    }

    if (authenticate && owner === null && !PUBLIC_V1_PATHS.has(c.req.path)) {
      c.header('WWW-Authenticate', 'Bearer');
      return c.json(
        { error: { code: 'UNAUTHORIZED', message: 'A valid API key is required: Authorization: Bearer <key> or X-API-Key' } },
        401,
      );
    }
    await next();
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
