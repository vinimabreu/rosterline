import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createProviderRegistry, customProvider, type LanguageModel } from "ai";

export type ProviderName = "anthropic" | "openai" | "google";

/**
 * The only models the assistant can use, with the list prices it budgets against
 * (US dollars per million tokens, standard tier, read from each provider's pricing page).
 */
export const MODEL_CATALOG = [
  { id: "anthropic:claude-haiku-5-5", provider: "anthropic", model: "claude-haiku-5-5", usdPerMTok: { input: 0.1, output: 0.5 }, priceRead: "platform.claude.com pricing, 2026-12-16" },
  { id: "openai:gpt-5.4-mini", provider: "openai", model: "gpt-5.4-mini", usdPerMTok: { input: 0.75, output: 4.5 }, priceRead: "developers.openai.com/api/docs/pricing, 2026-12-17" },
  { id: "google:gemini-3.1-flash-lite", provider: "google", model: "gemini-3.1-flash-lite", usdPerMTok: { input: 0.25, output: 1.5 }, priceRead: "ai.google.dev/gemini-api/docs/pricing, 2026-12-17" },
] as const satisfies ReadonlyArray<{ id: string; provider: ProviderName; model: string; usdPerMTok: { input: number; output: number }; priceRead: string }>;

export type ModelEntry = (typeof MODEL_CATALOG)[number];
export type ModelId = ModelEntry["id"];

/** Where each provider's key is read from. Keys never live in the repository. */
export const KEY_ENV: Record<ProviderName, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
};

export class UnknownModelError extends Error {
  override name = "UnknownModelError";
}

/**
 * A catalog entry for "provider:model". A bare model id is refused: handed to the AI
 * SDK as a string it would be routed to the hosted AI Gateway instead of the provider.
 */
export function catalogEntry(id: string): ModelEntry {
  const entry = MODEL_CATALOG.find((m) => m.id === id);
  if (entry) return entry;
  const hint = id.includes(":") ? "it is not in the catalog" : "a bare model id would be sent to the AI Gateway";
  throw new UnknownModelError(`unknown assistant model "${id}": use one of ${MODEL_CATALOG.map((m) => m.id).join(", ")}; ${hint}`);
}

export function priceOf(provider: ProviderName, model: string): { input: number; output: number } | null {
  return MODEL_CATALOG.find((m) => m.provider === provider && m.model === model)?.usdPerMTok ?? null;
}

export interface RegistryOptions {
  keys: Partial<Record<ProviderName, string>>;
  /** The fetch each provider uses: live, recording or replaying. */
  fetchFor: (provider: ProviderName) => typeof globalThis.fetch;
}

/**
 * A registry with exactly the catalog's models and no fallback, so nothing outside the
 * catalog can be reached. OpenAI goes through Chat Completions, sent with store: false.
 *
 * Build one per question. Ids the SDK makes up (Gemini returns tool calls without one)
 * then count up from call-1 each time, so the same question sends the same request,
 * which is what a replay is matched on.
 */
export function modelRegistry({ keys, fetchFor }: RegistryOptions) {
  // A replay never sends a request, so a placeholder key is enough there.
  const key = (p: ProviderName) => keys[p] ?? "not-set";
  let n = 0;
  const generateId = () => `call-${++n}`;
  const anthropic = createAnthropic({ apiKey: key("anthropic"), fetch: fetchFor("anthropic"), generateId });
  const openai = createOpenAI({ apiKey: key("openai"), fetch: fetchFor("openai") });
  const google = createGoogleGenerativeAI({ apiKey: key("google"), fetch: fetchFor("google"), generateId });
  return createProviderRegistry({
    anthropic: customProvider({ languageModels: { "claude-haiku-5-5": anthropic("claude-haiku-5-5") } }),
    openai: customProvider({ languageModels: { "gpt-5.4-mini": openai.chat("gpt-5.4-mini") } }),
    google: customProvider({ languageModels: { "gemini-3.1-flash-lite": google("gemini-3.1-flash-lite") } }),
  });
}

export function resolveModel(registry: ReturnType<typeof modelRegistry>, id: string): LanguageModel {
  return registry.languageModel(catalogEntry(id).id);
}
