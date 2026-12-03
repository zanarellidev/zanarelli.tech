import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto } from 'node:crypto';
import { cleanName, cleanText, tooFast, verifyIdToken } from './logic.js';

const CLIENT = 'client.apps.googleusercontent.com';
const pair = await webcrypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify']);
const jwk = { ...await webcrypto.subtle.exportKey('jwk', pair.publicKey), kid: 'k1', alg: 'RS256' };
const keys = async () => [jwk];
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Date.now();
const claims = { iss: 'https://accounts.google.com', aud: CLIENT, sub: '42', name: 'Ana Souza', exp: now / 1000 + 3600 };

async function token(payload = claims, header = { alg: 'RS256', kid: 'k1' }) {
  const head = b64(header);
  const body = b64(payload);
  const signature = Buffer.from(await webcrypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${body}`))).toString('base64url');
  return `${head}.${body}.${signature}`;
}

test('accepts a valid token and returns the verified name', async () => {
  const user = await verifyIdToken(await token(), { clientId: CLIENT, now, keys });
  assert.deepEqual(user, { sub: '42', name: 'Ana Souza', exp: claims.exp * 1000 });
});

for (const [label, payload] of [
  ['wrong audience', { ...claims, aud: 'other' }],
  ['wrong issuer', { ...claims, iss: 'https://evil.example' }],
  ['expired', { ...claims, exp: now / 1000 - 1 }],
  ['no subject', { ...claims, sub: '' }],
]) {
  test(`rejects ${label}`, async () => {
    await assert.rejects(verifyIdToken(await token(payload), { clientId: CLIENT, now, keys }));
  });
}

test('rejects a forged signature and an unknown key', async () => {
  const good = await token();
  const [head, body] = good.split('.');
  await assert.rejects(verifyIdToken(`${head}.${body}.AAAA`, { clientId: CLIENT, now, keys }));
  await assert.rejects(verifyIdToken(await token(claims, { alg: 'RS256', kid: 'zz' }), { clientId: CLIENT, now, keys }));
  await assert.rejects(verifyIdToken(await token(claims, { alg: 'none' }), { clientId: CLIENT, now, keys }));
});

test('cleans names and text', () => {
  assert.equal(cleanName('  Ana\u202e Souza\u200b '), 'Ana Souza');
  assert.equal(cleanName(''), 'Leitor');
  assert.equal(cleanText(' oi\n\n  tudo\tbem '), 'oi tudo bem');
  assert.equal(cleanText('x'.repeat(900)).length, 500);
  assert.equal(cleanText(42), '');
});

test('rate limit allows one line every two seconds', () => {
  assert.equal(tooFast(1000, 2500), true);
  assert.equal(tooFast(1000, 3000), false);
  assert.equal(tooFast(undefined, 3000), false);
});
