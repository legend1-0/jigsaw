import { defineConfig } from 'vite';

// The engine lives in ../../packages/engine and is imported by relative path.
export default defineConfig({
  server: { fs: { allow: ['../..'] } },
  worker: { format: 'es' },
});
