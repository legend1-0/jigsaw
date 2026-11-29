import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: run the server on :3000 (cd server && npm start); Vite proxies to it.
export default defineConfig({
  plugins: [react()],
  server: {
    fs: { allow: ['../..'] },
    proxy: {
      '/api': 'http://localhost:3000',
      '/images': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
  worker: { format: 'es' },
});
