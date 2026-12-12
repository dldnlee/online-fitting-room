import { serve } from '@hono/node-server';
import { createApp, type AppOptions } from './app';
import { parseApiKeys } from './auth';

const positiveInt = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer (got "${raw}")`);
  return n;
};

function configFromEnv(): AppOptions & { keyCount: number } {
  const apiKeys = parseApiKeys(process.env.API_KEYS);
  const anonymous = positiveInt('RATE_LIMIT_PER_MIN');
  const authenticated = positiveInt('RATE_LIMIT_KEY_PER_MIN');
  const rateLimit = process.env.RATE_LIMIT === 'off' ? false : { anonymous, authenticated };
  return {
    corsOrigin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()) : undefined,
    apiKeys,
    keyCount: apiKeys.length,
    rateLimit,
    trustProxy: process.env.TRUST_PROXY === 'true',
  };
}

let config: ReturnType<typeof configFromEnv>;
try {
  config = configFromEnv();
} catch (e) {
  // A bad key list must stop the server, never leave it running open or half-protected.
  console.error(`Invalid configuration: ${(e as Error).message}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8787);
const { keyCount, ...options } = config;
const app = createApp(options);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Fit API listening on http://localhost:${info.port}`);
  console.log(
    keyCount > 0
      ? `Authentication: ON (${keyCount} API key${keyCount === 1 ? '' : 's'})`
      : 'Authentication: OFF. Anyone who can reach this port can call the API; set API_KEYS before exposing it.',
  );
  console.log(options.rateLimit === false ? 'Rate limiting: OFF' : 'Rate limiting: ON');
});
