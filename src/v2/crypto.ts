/** Small WebCrypto helpers for v2 auth. */

const enc = new TextEncoder();

export function base64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Unambiguous characters for codes people type: no 0/O, 1/I/L. 31 symbols. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A random code like "K7PQ-M2XD": 8 symbols, about 40 bits. Unbiased: bytes ≥ 248 (8 × 31) are redrawn. */
export function inviteCode(): string {
  const limit = Math.floor(256 / CODE_ALPHABET.length) * CODE_ALPHABET.length;
  let s = "";
  while (s.length < 8) {
    for (const b of randomBytes(16)) {
      if (b < limit && s.length < 8) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
  }
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Normalises what someone typed: case, spaces and dashes don't matter. */
export function normaliseInviteCode(v: string): string | null {
  const s = v.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== 8 || [...s].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
