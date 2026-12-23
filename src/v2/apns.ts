import { pemToDer } from "../appleMaps";
import { base64urlEncode } from "./crypto";

/**
 * Apple Push Notification service, for Live Activities only (push-to-start, update, end).
 * Docs: developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications
 *   POST https://api.push.apple.com/3/device/<token>          (TestFlight and App Store builds)
 *   POST https://api.sandbox.push.apple.com/3/device/<token>  (builds installed from Xcode)
 *   headers: authorization: bearer <ES256 JWT {iss: team id, iat}, header {kid}>,
 *            apns-push-type: liveactivity, apns-topic: <bundle id>.push-type.liveactivity, apns-priority: 5 | 10
 * Provider tokens are valid for an hour, and Apple refuses new ones more often than every 20 minutes:
 * one is made per Worker isolate and reused for 50 minutes.
 * Errors carry only the status and Apple's reason ("Unregistered", "BadDeviceToken"…), never a device token.
 */

export type ApnsEnv = "production" | "development";

export interface PushRequest {
  token: string;
  env: ApnsEnv;
  priority: 5 | 10;
  /** Unix seconds after which APNs stops trying to deliver. */
  expiration: number;
  payload: { aps: Record<string, unknown> };
}

export interface PushResult {
  status: number;
  /** Apple's reason on failure, e.g. "Unregistered". */
  reason?: string;
  /** Apple's id for the notification (the apns-id response header), to look it up in Apple's push console. */
  apnsId?: string;
}

export interface PushSender {
  send(request: PushRequest): Promise<PushResult>;
}

/** Statuses and reasons that mean the token will never work again: forget it. */
export function tokenIsDead(result: PushResult): boolean {
  return (
    result.status === 410 ||
    (result.status === 400 && ["BadDeviceToken", "DeviceTokenNotForTopic"].includes(result.reason ?? ""))
  );
}

const HOSTS: Record<ApnsEnv, string> = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
};
const PROVIDER_TOKEN_LIFETIME = 50 * 60;
const TIMEOUT_MS = 5000;

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApnsConfig {
  keyP8: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  fetch?: FetchFn;
  now?: () => number;
}

const b64urlJson = (o: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(o)));

export class ApnsClient implements PushSender {
  private key?: Promise<CryptoKey>;
  private provider?: { token: string; madeAt: number };
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(private readonly cfg: ApnsConfig) {
    this.fetchFn = cfg.fetch ?? ((input, init) => fetch(input, init));
    this.now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private signingKey(): Promise<CryptoKey> {
    this.key ??= crypto.subtle
      .importKey("pkcs8", pemToDer(this.cfg.keyP8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
      .catch((e) => {
        this.key = undefined;
        throw e;
      });
    return this.key;
  }

  /** The provider token (JWT), reused for 50 minutes. */
  async providerToken(): Promise<string> {
    const now = this.now();
    if (this.provider && now - this.provider.madeAt < PROVIDER_TOKEN_LIFETIME) return this.provider.token;
    const input = `${b64urlJson({ alg: "ES256", kid: this.cfg.keyId.trim() })}.${b64urlJson({ iss: this.cfg.teamId.trim(), iat: now })}`;
    // WebCrypto ECDSA gives raw r||s (64 bytes), which is exactly the JWS ES256 signature format.
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await this.signingKey(), new TextEncoder().encode(input));
    const token = `${input}.${base64urlEncode(new Uint8Array(sig))}`;
    this.provider = { token, madeAt: now };
    return token;
  }

  async send(request: PushRequest): Promise<PushResult> {
    let res: Response;
    try {
      res = await this.fetchFn(`${HOSTS[request.env]}/3/device/${request.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${await this.providerToken()}`,
          "apns-push-type": "liveactivity",
          "apns-topic": `${this.cfg.bundleId}.push-type.liveactivity`,
          "apns-priority": String(request.priority),
          "apns-expiration": String(request.expiration),
          "content-type": "application/json",
        },
        body: JSON.stringify(request.payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      return { status: 0, reason: e instanceof Error ? e.name : "network" };
    }
    const apnsId = res.headers.get("apns-id") ?? undefined;
    const id = apnsId ? { apnsId } : {};
    if (res.ok) return { status: res.status, ...id };
    const body = (await res.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === "string" ? body.reason : undefined;
    if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") this.provider = undefined;
    return { status: res.status, ...(reason ? { reason } : {}), ...id };
  }
}

type ApnsEnvVars = { APNS_KEY_P8?: string; APNS_KEY_ID?: string; APPLE_TEAM_ID?: string; APPLE_CLIENT_IDS?: string };

/** The names of the APNs settings that aren't set (names only, never values). Empty when pushes can be sent. */
export function apnsMissing(env: ApnsEnvVars): string[] {
  const names = ["APNS_KEY_P8", "APNS_KEY_ID", "APPLE_TEAM_ID", "APPLE_CLIENT_IDS"] as const;
  return names.filter((n) => !(env[n] ?? "").trim());
}

/** The APNs client, or undefined when the APNs secrets or the bundle id aren't set (pushes are then skipped). */
export function apnsFromEnv(env: {
  APNS_KEY_P8?: string;
  APNS_KEY_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_CLIENT_IDS?: string;
}): ApnsClient | undefined {
  const bundleId = (env.APPLE_CLIENT_IDS ?? "").split(",").map((s) => s.trim()).find(Boolean);
  if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APPLE_TEAM_ID || !bundleId) return undefined;
  return new ApnsClient({ keyP8: env.APNS_KEY_P8, keyId: env.APNS_KEY_ID, teamId: env.APPLE_TEAM_ID, bundleId });
}
