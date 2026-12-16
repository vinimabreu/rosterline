export const SESSION_COOKIE = "rosterline_session";
export const SESSION_TTL_DAYS = 14;

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

function protocolOf(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return forwarded || new URL(request.url).protocol.replace(":", "");
}

function isSecure(request: Request): boolean {
  return process.env.APP_ORIGIN?.startsWith("https://") === true || protocolOf(request) === "https";
}

/**
 * The origin the browser addressed: APP_ORIGIN when set, else the Host header.
 * request.url cannot tell, because Next rewrites its host to localhost.
 */
export function requestOrigin(request: Request, appOrigin = process.env.APP_ORIGIN): string | null {
  if (appOrigin) return appOrigin;
  const host = request.headers.get("host");
  return host ? `${protocolOf(request)}://${host}` : null;
}

export function sessionCookie(request: Request, token: string): string {
  const attrs = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${SESSION_TTL_DAYS * 86_400}`];
  if (isSecure(request)) attrs.push("Secure");
  return attrs.join("; ");
}

export function clearedSessionCookie(request: Request): string {
  const attrs = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isSecure(request)) attrs.push("Secure");
  return attrs.join("; ");
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Cross-site request check for cookie-authenticated routes: a state-changing request
 * must carry an Origin equal to the origin it was sent to (APP_ORIGIN, or the Host
 * header). The Stripe webhook does not call this; Stripe sends no Origin and is
 * authenticated by its signature instead.
 */
export function sameOrigin(request: Request, appOrigin = process.env.APP_ORIGIN): boolean {
  if (!UNSAFE.has(request.method.toUpperCase())) return true;
  const origin = request.headers.get("origin");
  const expected = requestOrigin(request, appOrigin);
  return origin !== null && origin !== "null" && expected !== null && origin === expected;
}
