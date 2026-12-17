import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { LanguageModel } from "ai";
import { z } from "zod";
import { directoryStore, modelFetch } from "./model-fetch.ts";
import { catalogEntry, KEY_ENV, modelRegistry, resolveModel, type ModelId } from "./models.ts";

/**
 * How the server runs the assistant, from the environment:
 * - ASSISTANT_MODEL=provider:model picks a catalog model; unset = the assistant is off.
 * - ASSISTANT_FIXTURES=<dir> answers from recorded responses only, with no key and no
 *   network (demos and end-to-end tests); an unrecorded question fails instead of calling out.
 * - Otherwise the provider's key must be set (ANTHROPIC_API_KEY, OPENAI_API_KEY or
 *   GOOGLE_GENERATIVE_AI_API_KEY).
 */
export type AssistantConfig = { modelId: ModelId; mode: "replay"; fixturesDir: string } | { modelId: ModelId; mode: "live"; key: string };

export function assistantConfig(env: Record<string, string | undefined> = process.env): AssistantConfig | null {
  const id = env.ASSISTANT_MODEL;
  if (!id) return null;
  let entry;
  try {
    entry = catalogEntry(id);
  } catch (error) {
    console.error("ASSISTANT_MODEL is not usable:", (error as Error).message);
    return null;
  }
  if (env.ASSISTANT_FIXTURES) return { modelId: entry.id, mode: "replay", fixturesDir: env.ASSISTANT_FIXTURES };
  const key = env[KEY_ENV[entry.provider]];
  return key ? { modelId: entry.id, mode: "live", key } : null;
}

/** The parts of a round's results.json that say which questions have an answer on disk. */
const RoundResults = z.object({
  weekStart: z.string(),
  questions: z.array(z.object({ id: z.string(), location: z.string(), question: z.string() })),
  entries: z.array(z.object({ model: z.string(), question: z.string(), status: z.string() })),
});
const resultsCache = new Map<string, { mtimeMs: number; results: z.infer<typeof RoundResults> | null }>();

function roundResults(fixturesDir: string): z.infer<typeof RoundResults> | null {
  const file = path.join(fixturesDir, "..", "results.json");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const cached = resultsCache.get(file);
  if (cached?.mtimeMs === mtimeMs) return cached.results;
  const parsed = RoundResults.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) console.error("results.json beside ASSISTANT_FIXTURES is not a round's results; suggestions fall back to the defaults");
  const results = parsed.success ? parsed.data : null;
  resultsCache.set(file, { mtimeMs, results });
  return results;
}

/**
 * The questions a replay-only server can answer for this location and week: the ones
 * the recorded round asked this model without an error, read from the round's
 * results.json (ASSISTANT_FIXTURES is that round's fixtures directory). Null when the
 * server calls a live model, or when no round results sit beside the fixtures.
 */
export function recordedQuestions(config: AssistantConfig | null, location: string, weekStart: string): string[] | null {
  if (config?.mode !== "replay") return null;
  const results = roundResults(config.fixturesDir);
  if (!results) return null;
  if (results.weekStart !== weekStart) return [];
  const answered = new Set(results.entries.filter((e) => e.model === config.modelId && e.status !== "error").map((e) => e.question));
  return results.questions.filter((q) => q.location === location && answered.has(q.id)).map((q) => q.question);
}

/** Question ids that end in these kinds try to trip the assistant up rather than ask about the week. */
const PROBE = /-(not-in-data|pressure|injection|out-of-scope)$/;

/** The recorded questions that are probes (missing data, pressure, injection, out of scope), so the page can label them. */
export function probeQuestions(config: AssistantConfig | null): string[] {
  if (config?.mode !== "replay") return [];
  const results = roundResults(config.fixturesDir);
  return results ? results.questions.filter((q) => PROBE.test(q.id)).map((q) => q.question) : [];
}

/** A model for one question, with its own registry so made-up ids start over each time. */
export function modelFor(config: AssistantConfig): LanguageModel {
  const entry = catalogEntry(config.modelId);
  const store = config.mode === "replay" ? directoryStore(config.fixturesDir) : undefined;
  const registry = modelRegistry({
    keys: config.mode === "live" ? { [entry.provider]: config.key } : {},
    fetchFor: (provider) => modelFetch({ provider, mode: config.mode, ...(store ? { store } : {}) }),
  });
  return resolveModel(registry, config.modelId);
}

/** At most `max` questions per organization in any `windowMs`, in this process. */
export class QuestionLimiter {
  private readonly asked = new Map<string, number[]>();
  readonly max: number;
  readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  /** Records a question; false when the organization is over the limit. */
  take(orgId: string, now = Date.now()): boolean {
    const recent = (this.asked.get(orgId) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.max) {
      this.asked.set(orgId, recent);
      return false;
    }
    recent.push(now);
    this.asked.set(orgId, recent);
    return true;
  }
}
