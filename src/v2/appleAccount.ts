import { pemToDer } from "../appleMaps";
import { errorWord } from "../http";
import { base64urlDecode, base64urlEncode } from "./crypto";

/**
 * Disconnects an account that has been deleted from Sign in with Apple, so that the app goes from the person's Apple
 * Account settings. Apple only takes a token for that, and we keep none: the app has the person confirm with Apple, and
 * the one-time code that gives is exchanged here for a token, which is revoked at once. Neither is stored or logged.
 * Docs: developer.apple.com/documentation/signinwithapplerestapi, "Generate and validate tokens" and "Revoke tokens"
 *   POST https://appleid.apple.com/auth/token   { client_id, client_secret, code, grant_type: "authorization_code" }
 *   POST https://appleid.apple.com/auth/revoke  { client_id, client_secret, token, token_type_hint }
 *   client_secret: an ES256 JWT { iss: team id, iat, exp, aud: https://appleid.apple.com, sub: client id }, header { kid }
 */
export interface AppleAccount {
  /** True: disconnected. `isTheirs`: whether an Apple user id is the person's. Never throws. */
  disconnect(code: string, isTheirs: (sub: string) => Promise<boolean>): Promise<boolean>;
}

const APPLE = "https://appleid.apple.com";
/** Each. With a second try at the revoke, that's still inside the app's 20 seconds. */
const TIMEOUT_MS = 4000;

export interface AppleAccountConfig {
  keyP8: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  clientId: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

/** What a one-time code from the app looks like, near enough: one word, not too long. */
export const isAuthorizationCode = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]{1,1024}$/.test(v);

export class AppleAccountClient implements AppleAccount {
  constructor(private readonly cfg: AppleAccountConfig) {}

  async disconnect(code: string, isTheirs: (sub: string) => Promise<boolean>): Promise<boolean> {
    try {
      const exchanged = await this.post("/auth/token", { code, grant_type: "authorization_code" });
      if (!exchanged.ok) return failed(`exchange HTTP ${exchanged.status}`);
      const tokens = (await exchanged.json()) as { refresh_token?: unknown; access_token?: unknown; id_token?: unknown };
      // Straight from Apple, so its signature needn't be checked. They may have confirmed with another Apple Account, which
      // could be someone else's here: that one is left as it is.
      const sub = subject(tokens.id_token);
      if (!sub || !(await isTheirs(sub))) return failed("another Apple Account");
      const [token, hint] = typeof tokens.refresh_token === "string" ? [tokens.refresh_token, "refresh_token"] : [tokens.access_token, "access_token"];
      if (typeof token !== "string") return failed("no token");
      const revoke = () => this.post("/auth/revoke", { token, token_type_hint: hint });
      // The code is used up, so there's no other chance.
      let revoked = await revoke().catch(() => null);
      if (!revoked || revoked.status >= 500) revoked = await revoke();
      if (!revoked.ok) return failed(`revoke HTTP ${revoked.status}`);
      console.log("Apple disconnect: done");
      return true;
    } catch (e) {
      return failed(errorWord(e));
    }
  }

  private async post(path: string, form: Record<string, string>): Promise<Response> {
    const body = new URLSearchParams({ client_id: this.cfg.clientId, client_secret: await this.clientSecret(), ...form });
    return (this.cfg.fetch ?? ((input, init) => fetch(input, init)))(`${APPLE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private async clientSecret(): Promise<string> {
    const now = this.cfg.now?.() ?? Math.floor(Date.now() / 1000);
    const part = (o: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
    const input = `${part({ alg: "ES256", kid: this.cfg.keyId.trim() })}.${part({
      iss: this.cfg.teamId.trim(), iat: now, exp: now + 300, aud: APPLE, sub: this.cfg.clientId,
    })}`;
    const key = await crypto.subtle.importKey("pkcs8", pemToDer(this.cfg.keyP8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(input));
    return `${input}.${base64urlEncode(new Uint8Array(signature))}`;
  }
}

function failed(why: string): false {
  console.warn(`Apple disconnect: ${why}`);
  return false;
}

function subject(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(idToken.split(".")[1]))) as { sub?: unknown };
    return typeof claims.sub === "string" && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

/** undefined while its settings aren't all there: accounts are still deleted, and the person is told how to do the rest. */
export function appleAccountFromEnv(env: {
  APPLE_SIGN_IN_KEY_P8?: string;
  APPLE_SIGN_IN_KEY_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_CLIENT_IDS?: string;
}): AppleAccountClient | undefined {
  const clientId = (env.APPLE_CLIENT_IDS ?? "").split(",").map((s) => s.trim()).find(Boolean);
  if (!env.APPLE_SIGN_IN_KEY_P8 || !env.APPLE_SIGN_IN_KEY_ID || !env.APPLE_TEAM_ID || !clientId) return undefined;
  return new AppleAccountClient({ keyP8: env.APPLE_SIGN_IN_KEY_P8, keyId: env.APPLE_SIGN_IN_KEY_ID, teamId: env.APPLE_TEAM_ID, clientId });
}
