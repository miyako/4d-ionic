const K = new Uint32Array(64);
const H0 = new Uint32Array(8);
{
  // Round constants are the fractional bits of cube/square roots of the first primes.
  const frac = (x: number) => ((x - Math.floor(x)) * 0x1_0000_0000) | 0;
  let n = 0;
  for (let p = 2; n < 64; p++) {
    let prime = true;
    for (let d = 2; d * d <= p; d++) if (p % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (n < 8) H0[n] = frac(Math.sqrt(p));
    K[n++] = frac(Math.cbrt(p));
  }
}

/** Synchronous SHA-256 (hex). WebCrypto is asynchronous and missing on plain-HTTP pages. */
export function sha256(text: string): string {
  const input = new TextEncoder().encode(text);
  const data = new Uint8Array((((input.length + 8) >> 6) + 1) << 6);
  data.set(input);
  data[input.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(data.length - 8, Math.floor(input.length / 0x2000_0000));
  view.setUint32(data.length - 4, input.length << 3);
  const h = H0.slice();
  const w = new Uint32Array(64);
  const rot = (x: number, r: number) => (x >>> r) | (x << (32 - r));
  for (let at = 0; at < data.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      w[i] = w[i - 16]! + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10));
    }
    const v = Array.from(h) as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const [a, b, c, d, e, f, g, hh] = v;
      const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      v[7] = g; v[6] = f; v[5] = e; v[4] = (d + t1) | 0; v[3] = c; v[2] = b; v[1] = a; v[0] = (t1 + t2) | 0;
    }
    for (let i = 0; i < 8; i++) h[i] = h[i]! + v[i]!;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}
