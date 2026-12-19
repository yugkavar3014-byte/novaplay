// Browser-side verifier: recomputes a result from revealed seeds, independent of the server.
async function hmacFloats(serverSeed, clientSeed, nonce, count) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(serverSeed), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out = [];
  for (let cursor = 0; out.length < count; cursor++) {
    const buf = new DataView(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${clientSeed}:${nonce}:${cursor}`)));
    for (let i = 0; i < 32 && out.length < count; i += 4) out.push(buf.getUint32(i) / 2 ** 32);
  }
  return out;
}
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function verify(serverSeed, clientSeed, nonce) {
  if (!serverSeed || !clientSeed) throw new Error('Enter the revealed server seed and the client seed');
  const v = await hmacFloats(serverSeed, clientSeed, nonce, 24);
  const crash = Math.min(1e6, Math.max(1, Math.floor(99 / (1 - v[0])) / 100));
  const tiles = [...Array(25).keys()];
  for (let i = 24; i > 0; i--) { const j = Math.floor(v[24 - i] * (i + 1)); [tiles[i], tiles[j]] = [tiles[j], tiles[i]]; }
  return [
    `Server seed hash: ${await sha256(serverSeed)}`,
    `Dice roll: ${(Math.floor(v[0] * 10000) / 100).toFixed(2)}`,
    `Rocket crash point: ${crash}×`,
    `Wheel segment: ${Math.floor(v[0] * 10)}`,
    `Mines order (first N are mines): ${tiles.join(', ')}`,
  ].join('<br>');
}
