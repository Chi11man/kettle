import { base64urlEncode, sha256Hex } from "../src/v2/crypto";
import type { AppleJwk } from "../src/v2/appleId";

/** A test stand-in for Apple's signing key: real RS256 tokens, so the whole verifier runs. */
export const TEST_CLIENT_ID = "com.example.kettle";
export const TEST_KID = "test-kid-1";

interface TestKey {
  privateKey: CryptoKey;
  jwk: AppleJwk;
}

async function makeKey(kid: string): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, jwk: { kty: "RSA", kid, use: "sig", alg: "RS256", n: pub.n!, e: pub.e! } };
}

let keys: Promise<{ apple: TestKey; impostor: TestKey }> | undefined;
/** Apple's (test) key, plus an impostor key Apple never published. Made once per test file. */
export function testKeys() {
  keys ??= Promise.all([makeKey(TEST_KID), makeKey(TEST_KID)]).then(([apple, impostor]) => ({ apple, impostor }));
  return keys;
}

const b64json = (v: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(v)));

export async function signToken(header: Record<string, unknown>, claims: Record<string, unknown>, key?: CryptoKey): Promise<string> {
  const signingKey = key ?? (await testKeys()).apple.privateKey;
  const input = `${b64json(header)}.${b64json(claims)}`;
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, new TextEncoder().encode(input)));
  return `${input}.${base64urlEncode(sig)}`;
}

let nonceCounter = 0;
/** A fresh raw nonce, as the app would make one. */
export const newNonce = () => `test-nonce-${++nonceCounter}-${crypto.randomUUID()}`;

/** An identity token Apple would issue for `sub` at time `now`, bound to `nonce`. */
export async function appleToken(sub: string, nonce: string, now: number, overrides: Record<string, unknown> = {}, key?: CryptoKey) {
  const claims = {
    iss: "https://appleid.apple.com",
    aud: TEST_CLIENT_ID,
    exp: now + 600,
    iat: now,
    sub,
    nonce: await sha256Hex(nonce),
    nonce_supported: true,
    ...overrides,
  };
  return signToken({ alg: "RS256", kid: TEST_KID }, claims, key);
}
