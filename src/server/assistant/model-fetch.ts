import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { priceOf, type ProviderName } from "./models.ts";

/**
 * The fetch the model providers use. It records provider responses, replays them with
 * no network, and counts and caps requests and spend in every mode, so the number of
 * paid requests approved for a round is the number that can be sent.
 *
 * A fixture holds the request body, the response status and the response body. No
 * header is stored (keys, organization and project ids, request ids travel in headers)
 * and no query string (a key could be in one).
 */

export interface Fixture {
  provider: ProviderName;
  path: string;
  request: unknown;
  status: number;
  response: unknown;
}

export interface FixtureStore {
  get(key: string): Fixture | null;
  put(key: string, fixture: Fixture): void;
}

export class FixtureMissingError extends Error {
  override name = "FixtureMissingError";
}

export class SpendLimitError extends Error {
  override name = "SpendLimitError";
}

/** JSON with object keys sorted at every level, so equal bodies give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function fixtureKey(provider: ProviderName, urlPath: string, body: unknown): string {
  const hash = createHash("sha256").update(`${provider}\n${urlPath}\n${canonicalJson(body)}`).digest("hex");
  return `${provider}-${hash.slice(0, 32)}`;
}

/** One JSON file per fixture, named by its key. */
export function directoryStore(dir: string): FixtureStore {
  const file = (key: string) => {
    if (!/^[a-z]+-[0-9a-f]{32}$/.test(key)) throw new Error(`bad fixture key ${key}`);
    return path.join(dir, `${key}.json`);
  };
  return {
    get(key) {
      const f = file(key);
      return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Fixture) : null;
    },
    put(key, fixture) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file(key), `${JSON.stringify(fixture, null, 2)}\n`);
    },
  };
}

export function memoryStore(): FixtureStore & { entries: Map<string, Fixture> } {
  const entries = new Map<string, Fixture>();
  return { entries, get: (k) => entries.get(k) ?? null, put: (k, f) => void entries.set(k, f) };
}

/** Tokens billed for one response, from each provider's usage block. */
export function usageOf(provider: ProviderName, body: unknown): { input: number; output: number } {
  const b = (body ?? {}) as Record<string, Record<string, number | undefined> | undefined>;
  if (provider === "anthropic") {
    const u = b.usage ?? {};
    return { input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), output: u.output_tokens ?? 0 };
  }
  if (provider === "openai") {
    const u = b.usage ?? {};
    return { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0 };
  }
  const u = b.usageMetadata ?? {};
  return { input: u.promptTokenCount ?? 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
}

/** The model a request is for: in the body for Anthropic and OpenAI, in the path for Google. */
export function modelOf(provider: ProviderName, urlPath: string, body: unknown): string {
  if (provider === "google") return /\/models\/([^/:]+)/.exec(urlPath)?.[1] ?? "unknown";
  const model = (body as { model?: unknown } | null)?.model;
  return typeof model === "string" ? model : "unknown";
}

export class SpendLimit {
  requests = 0;
  usd = 0;
  readonly maxRequests: number;
  readonly maxUsd: number;
  /** `spent` carries over what earlier runs of the same round already used. */
  constructor(limits: { maxRequests: number; maxUsd: number }, spent: { requests: number; usd: number } = { requests: 0, usd: 0 }) {
    this.maxRequests = limits.maxRequests;
    this.maxUsd = limits.maxUsd;
    this.requests = spent.requests;
    this.usd = spent.usd;
  }
  /** Refuses the next request once either cap is reached. */
  before(): void {
    if (this.requests >= this.maxRequests) throw new SpendLimitError(`request cap reached (${this.maxRequests})`);
    if (this.usd >= this.maxUsd) throw new SpendLimitError(`spend cap reached (US$${this.maxUsd})`);
    this.requests += 1;
  }
  after(provider: ProviderName, model: string, body: unknown): number {
    const price = priceOf(provider, model);
    if (!price) throw new SpendLimitError(`no price for ${provider}:${model}, so its spend cannot be capped`);
    const { input, output } = usageOf(provider, body);
    const cost = (input * price.input + output * price.output) / 1_000_000;
    this.usd += cost;
    return cost;
  }
}

export type FetchMode = "live" | "record" | "replay";

export interface ModelFetchOptions {
  provider: ProviderName;
  mode: FetchMode;
  store?: FixtureStore;
  limit?: SpendLimit;
  /** Called after each response, recorded or replayed. */
  onExchange?: (e: { key: string; provider: ProviderName; model: string; status: number; replayed: boolean; costUsd: number }) => void;
  base?: typeof globalThis.fetch;
}

function urlOf(input: Parameters<typeof globalThis.fetch>[0]): URL {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
}

export function modelFetch(options: ModelFetchOptions): typeof globalThis.fetch {
  const { provider, mode, store, limit, onExchange } = options;
  if ((mode === "record" || mode === "replay") && !store) throw new Error(`${mode} needs a fixture store`);
  const base = options.base ?? globalThis.fetch;
  const wrapped = async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = urlOf(input);
    if (typeof init?.body !== "string") throw new Error(`${provider} request without a JSON string body`);
    const body: unknown = JSON.parse(init.body);
    const key = fixtureKey(provider, url.pathname, body);
    const model = modelOf(provider, url.pathname, body);
    if (mode === "replay" || mode === "record") {
      // A recording that stopped part way resumes here: what is already on disk was paid
      // for once, so it is served again without the network and without counting.
      const fixture = store?.get(key);
      if (fixture) {
        onExchange?.({ key, provider, model, status: fixture.status, replayed: true, costUsd: 0 });
        return new Response(JSON.stringify(fixture.response), { status: fixture.status, headers: { "content-type": "application/json" } });
      }
      if (mode === "replay") throw new FixtureMissingError(`no recorded response for ${provider} ${url.pathname} (${key}); the request changed or was never recorded`);
    }
    limit?.before();
    const response = await base(input, init);
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Kept as text: an error page is still evidence of what came back.
    }
    const costUsd = response.ok && limit ? limit.after(provider, model, parsed) : 0;
    if (mode === "record" && response.ok) store?.put(key, { provider, path: url.pathname, request: body, status: response.status, response: parsed });
    onExchange?.({ key, provider, model, status: response.status, replayed: false, costUsd });
    return new Response(text, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "application/json" } });
  };
  return wrapped as typeof globalThis.fetch;
}
