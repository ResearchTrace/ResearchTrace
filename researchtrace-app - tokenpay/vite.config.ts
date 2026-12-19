import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function dataOrigin() {
  const value = process.env.RESEARCHTRACE_DATA_ORIGIN;
  if (!value) return '';
  const url = new URL(value);
  if (url.protocol !== 'https:' || value !== url.origin) throw new Error('RESEARCHTRACE_DATA_ORIGIN must be a bare HTTPS origin');
  return value;
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), { name: "tokendance-hosted", transformIndexHtml() {
    return mode === "hosted" ? [
      { tag: "meta", attrs: { name: "researchtrace-data-origin", content: dataOrigin() } },
      { tag: "meta", attrs: { name: "researchtrace-hosted", content: "true" } },
      { tag: "script", attrs: { src: "https://tokendance.space/hosting/v1/sdk.js" } },
    ] : [];
  } }],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
}));
