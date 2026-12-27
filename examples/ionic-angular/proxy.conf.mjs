// 4D Server refuses requests from a foreign origin, so the browser talks to the dev server, which forwards
// them without the Origin header. Deploy web apps the same way: behind one origin with 4D.
export default {
  '/rest': {
    target: process.env.FOURD_URL ?? 'http://127.0.0.1:38080',
    configure: (proxy) => { proxy.on('proxyReq', (request) => { request.removeHeader('origin'); }); },
  },
};
