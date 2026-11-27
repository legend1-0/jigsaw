import { defineConfig } from 'vite';

// Dev: the realtime server runs on :3000 (cd server && npm start).
export default defineConfig({
  server: {
    fs: { allow: ['../..'] },
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
  worker: { format: 'es' },
});
