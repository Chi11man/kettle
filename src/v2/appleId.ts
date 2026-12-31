import { base64urlDecode, sha256Hex } from "./crypto";

/**
 * Sign in with Apple: server-side verification of the identity token the app gets from
 * ASAuthorizationAppleIDCredential.identityToken. Checks, per Apple's "Verifying a user":
 *  - the signature, with Apple's public key (https://appleid.apple.com/auth/keys; RS256, matched by `kid`)
 *  - `iss` is https://appleid.apple.com
 *  - `aud` is one of our client ids (the app's bundle id)
 *  - it hasn't expired (`exp`), and wasn't issued in the future (`iat`)
 *  - the nonce: the app puts SHA-256(hex) of a random nonce in the Apple request and sends us the raw
 *    nonce; the token's `nonce` claim must be that hash. Replay of a used nonce is refused by the caller.
 */

export const APPLE_ISSUER = "https://appleid.apple.com";
export const APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys";
const CLOCK_SKEW = 60;
const MAX_TOKEN_LENGTH = 8 * 1024;

export interface AppleJwk {
  kty: string;
  kid: string;
  alg?: string;
  use?: string;
  n: string;
  e: string;
}

export interface AppleIdentity {
  /** Apple's stable user id for our team. Never stored or returned as-is (see accounts.ts). */
  sub: string;
  /** SHA-256 hex of the nonce, for replay protection. */
  nonceHash: string;
  exp: number;
}

export type AuthFailure = "malformed" | "unknownKey" | "badSignature" | "wrongIssuer" | "wrongAudience" | "expired" | "notYetValid" | "nonce";

export class AppleAuthError extends Error {
  constructor(public reason: AuthFailure) {
    super(`Apple identity token rejected: ${reason}`);
  }
}

/** Apple's keys couldn't be had. */
export class AppleKeysError extends Error {
  constructor(public status: number) {
    super("Apple keys unavailable");
  }
}

export interface IdentityVerifier {
  verify(identityToken: string, nonce: string): Promise<AppleIdentity>;
}

/** Where keys come from. `refresh` asks for a fresh copy (on an unknown `kid`, as Apple rotates keys). */
export type KeySource = (refresh: boolean) => Promise<AppleJwk[]>;

export class AppleIdVerifier implements IdentityVerifier {
  private imported = new Map<string, CryptoKey>();

  constructor(
    private audiences: readonly string[],
    private keys: KeySource,
    private now: () => number,
  ) {}

  async verify(identityToken: string, nonce: string): Promise<AppleIdentity> {
    if (typeof identityToken !== "string" || identityToken.length > MAX_TOKEN_LENGTH) throw new AppleAuthError("malformed");
    const parts = identityToken.split(".");
    if (parts.length !== 3) throw new AppleAuthError("malformed");
    const [h, p, sig] = parts;
    let header: { alg?: unknown; kid?: unknown };
    let claims: Record<string, unknown>;
    let signature: Uint8Array<ArrayBuffer>;
    try {
      header = JSON.parse(new TextDecoder().decode(base64urlDecode(h)));
      claims = JSON.parse(new TextDecoder().decode(base64urlDecode(p)));
      signature = base64urlDecode(sig);
    } catch {
      throw new AppleAuthError("malformed");
    }
    // Only RS256, as Apple publishes. Refusing anything else stops "alg: none" and algorithm-confusion tricks.
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new AppleAuthError("malformed");

    const key = await this.keyFor(header.kid);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(`${h}.${p}`));
    if (!ok) throw new AppleAuthError("badSignature");

    if (claims.iss !== APPLE_ISSUER) throw new AppleAuthError("wrongIssuer");
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.some((a) => typeof a === "string" && this.audiences.includes(a))) throw new AppleAuthError("wrongAudience");

    const now = this.now();
    if (typeof claims.exp !== "number" || now >= claims.exp + CLOCK_SKEW) throw new AppleAuthError("expired");
    if (typeof claims.iat === "number" && claims.iat > now + CLOCK_SKEW) throw new AppleAuthError("notYetValid");

    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new AppleAuthError("malformed");

    if (typeof nonce !== "string" || nonce.length < 16 || nonce.length > 256) throw new AppleAuthError("nonce");
    const nonceHash = await sha256Hex(nonce);
    if (claims.nonce !== nonceHash) throw new AppleAuthError("nonce");

    return { sub: claims.sub, nonceHash, exp: claims.exp };
  }

  private async keyFor(kid: string): Promise<CryptoKey> {
    const cached = this.imported.get(kid);
    if (cached) return cached;
    let jwk = (await this.keys(false)).find((k) => k.kid === kid);
    if (!jwk) jwk = (await this.keys(true)).find((k) => k.kid === kid);
    if (!jwk || jwk.kty !== "RSA" || (jwk.alg && jwk.alg !== "RS256")) throw new AppleAuthError("unknownKey");
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    this.imported.set(kid, key);
    return key;
  }
}

/**
 * Apple's keys from the network, cached in memory for 6 h. A forced refresh (unknown `kid`) is allowed
 * at most once a minute, so junk tokens can't make us hammer Apple.
 */
export function appleKeysFromNetwork(fetchFn: typeof fetch = fetch, now: () => number = () => Math.floor(Date.now() / 1000)): KeySource {
  let keys: AppleJwk[] = [];
  let fetchedAt = -Infinity;
  return async (refresh) => {
    const age = now() - fetchedAt;
    if (keys.length && age < 6 * 3600 && !(refresh && age >= 60)) return keys;
    const res = await fetchFn(APPLE_KEYS_URL, { headers: { accept: "application/json" } });
    if (!res.ok) {
      if (keys.length) return keys;
      throw new AppleKeysError(res.status);
    }
    const body = (await res.json()) as { keys?: AppleJwk[] };
    if (!Array.isArray(body.keys)) throw new AppleKeysError(502);
    keys = body.keys;
    fetchedAt = now();
    return keys;
  };
}
