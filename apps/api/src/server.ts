import { serve } from '@hono/node-server';
import { createApp } from './app';

const port = Number(process.env.PORT ?? 8787);
const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim())
  : undefined;

const app = createApp({ corsOrigin });

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Fit API listening on http://localhost:${info.port}`);
});
