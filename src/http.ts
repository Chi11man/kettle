export const MAX_BODY_BYTES = 16 * 1024;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** An error as it may be logged: what kind, never its message, which could repeat what someone sent. */
export function errorWord(e: unknown): string {
  if (e instanceof HttpError) return `HTTP ${e.status}`;
  return e instanceof Error && /^[A-Za-z0-9]{1,40}$/.test(e.name) ? e.name : "unknown";
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function errorResponse(status: number, message: string): Response {
  return json({ error: message }, status);
}

export async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  return parseJson(text);
}

export function parseJson(text: string): unknown {
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, "Body too large");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
}
