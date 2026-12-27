import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5182,
    // 4D Server refuses requests from a foreign origin, so the browser talks to the dev server, which
    // forwards them without the Origin header. Deploy web apps the same way: behind one origin with 4D.
    proxy: { '/rest': { target: process.env['FOURD_URL'] ?? 'http://127.0.0.1:38080', configure: (proxy) => { proxy.on('proxyReq', (r) => { r.removeHeader('origin'); }); } } },
  },
});
