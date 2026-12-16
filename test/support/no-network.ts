// Loaded with --import before every test file. Any connection that is not to this
// machine fails the test, so no test can reach Stripe, a model provider or anything else.
import net from "node:net";

const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);

/** Tests check this before trying a connection, so they never reach out without the guard. */
export const GUARD = Symbol.for("rosterline.no-network");
(globalThis as Record<symbol, unknown>)[GUARD] = true;
const original = net.Socket.prototype.connect;

function target(args: unknown[]): string | null {
  const [first, second] = args;
  // net.connect() and tls.connect() pass their already-normalized arguments as one array.
  if (Array.isArray(first)) return target(first);
  if (first !== null && typeof first === "object") {
    const o = first as { path?: string; host?: string };
    if (typeof o.path === "string") return null;
    return o.host ?? "localhost";
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return null; // unix socket path
  return typeof second === "string" ? second : "localhost";
}

net.Socket.prototype.connect = function guarded(this: net.Socket, ...args: unknown[]) {
  const host = target(args);
  if (host !== null && !LOCAL.has(host)) {
    throw new Error(`network access blocked in tests: ${host}`);
  }
  return (original as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

globalThis.fetch = async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  throw new Error(`network access blocked in tests: fetch ${url}`);
};
