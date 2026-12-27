import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  server: {
    port: 5180,
    // 4D Server refuses requests from a foreign origin, so the browser talks to the dev server, which
    // forwards them without the Origin header. Deploy web apps the same way: behind one origin with 4D.
    proxy: { '/rest': { target: process.env['FOURD_URL'] ?? 'http://127.0.0.1:38080', configure: (proxy) => { proxy.on('proxyReq', (r) => { r.removeHeader('origin'); }); } } },
  },
  // Only the native test build contains the generated users of the reference server.
  define: { __TEST_USERS__: mode === 'native-test' ? readFileSync(new URL('../../server/reference/Resources/seed.json', import.meta.url), 'utf8') : 'undefined' },
}));
