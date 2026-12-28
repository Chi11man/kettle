import { appleToken, newNonce } from "./appleTestKeys";
import { post, setup } from "./helpers";

export type Setup = ReturnType<typeof setup>;
export const auth = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });

/** Signs in (creating the account if needed) as the Apple user `sub`; returns the session token and body. */
export async function signIn(s: Setup, sub: string, displayName?: string) {
  const nonce = newNonce();
  const identityToken = await appleToken(sub, nonce, s.clock.t);
  const res = await s.call("/v2/auth/apple", post({ identityToken, nonce, ...(displayName ? { displayName } : {}) }, { "content-type": "application/json" }));
  const body = await res.json();
  return { res, body, token: body.token as string };
}

export async function v2(s: Setup, token: string, path: string, body?: unknown) {
  const res = await s.call(path, body === undefined ? { headers: auth(token) } : post(body, auth(token)));
  return { res, status: res.status, body: await res.json() };
}

/** A household with the given members (first one creates it, the others join by invite). Returns their tokens. */
export async function household(s: Setup, name: string, people: [sub: string, displayName: string][]) {
  const tokens: string[] = [];
  for (const [i, [sub, displayName]] of people.entries()) {
    const { token } = await signIn(s, sub, displayName);
    tokens.push(token);
    if (i === 0) {
      await v2(s, token, "/v2/households", { name });
    } else {
      const { body: invite } = await v2(s, tokens[0], "/v2/households/invites", {});
      await v2(s, token, "/v2/households/join", { code: invite.code });
    }
  }
  return tokens;
}

/** A POST /v2/trip body: a start, or with `leftAt` an update to that trip. */
export const trip = (o: Record<string, unknown> = {}) =>
  ({ destinationName: "Home", mode: "drive", ...("leftAt" in o ? {} : { start: true }), ...o });
