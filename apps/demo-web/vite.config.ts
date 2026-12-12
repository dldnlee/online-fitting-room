import { defineConfig } from 'vite';

// In dev/preview, forward /api/* to the Fit API so the browser needs no CORS setup.
const apiTarget = process.env.API_URL ?? 'http://localhost:8787';
const proxy = {
  '/api': {
    target: apiTarget,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ''),
  },
};

export default defineConfig({
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});
