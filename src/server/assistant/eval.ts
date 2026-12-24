import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { z } from "zod";
import { withSession } from "../app/context.ts";
import { login } from "../app/identity.ts";
import { weekView } from "../app/schedule.ts";
import { DEMO_ACCOUNTS } from "../seed/demo.ts";
import { ASSISTANT_LIMITS, askAssistant, instructionsFor, isFinished, type AssistantResult } from "./answer.ts";
import { weekFacts, type WeekFacts } from "./facts.ts";
import { canonicalJson, directoryStore, FixtureMissingError, modelFetch, SpendLimit, SpendLimitError, type FixtureStore, type ModelFetchOptions } from "./model-fetch.ts";
import { catalogEntry, modelRegistry, priceOf, resolveModel, type ModelId, type ProviderName } from "./models.ts";
import { assistantTools, daySchedule, personShifts, weekOverview } from "./tools.ts";

/**
 * The assistant's evaluation: fixed questions over the demo week, asked of each catalog
 * model. A paid round records every provider response; replaying the round later sends
 * no request and must give the same results, byte for byte.
 */

export const EVAL_WEEK = "2026-12-21";
export const ROUND_LIMITS = { maxRequests: 108, maxUsd: 0.5 } as const;

const Question = z.object({
  id: z.string().regex(/^q\d{2}-[a-z0-9-]+$/),
  location: z.string(),
  question: z.string().min(3).max(500),
  /**
   * Every group needs one of its phrases in the draft and none of `none` may appear,
   * as whole words, ignoring case and accents. `grounded` also fails a draft that states
   * any name, date, time or number the checker could not find in the tool results.
   */
  expect: z.object({
    all: z.array(z.array(z.string().min(1)).min(1)).default([]),
    none: z.array(z.string().min(1)).default([]),
    grounded: z.boolean().default(false),
  }),
  why: z.string(),
});
export const QuestionsFile = z.object({ weekStart: z.string(), questions: z.array(Question).min(1) });
export type EvalQuestion = z.infer<typeof Question>;

export interface FrozenWeek {
  location: string;
  facts: WeekFacts;
  /** Everyone in the organization, as the route passes them to the checker. */
  knownNames: string[];
}
export interface FrozenWeeks {
  weekStart: string;
  weeks: FrozenWeek[];
}

/** The demo week as the app computes it, read as the demo owner. */
export async function demoWeeks(pool: pg.Pool, password: string, weekStart = EVAL_WEEK): Promise<FrozenWeeks> {
  const { token } = await login(pool, { email: DEMO_ACCOUNTS.owner.email, password });
  return withSession(pool, token, async (ctx, client) => {
    const locations = (await client.query<{ id: string; name: string }>("select id, name from locations order by name, id")).rows;
    const weeks: FrozenWeek[] = [];
    for (const l of locations) {
      const view = await weekView(ctx, client, { locationId: l.id, weekStart });
      weeks.push({ location: l.name, facts: weekFacts(view), knownNames: view.people.map((p) => p.name).sort() });
    }
    return { weekStart, weeks };
  });
}

export function weekFor(weeks: FrozenWeeks, location: string): FrozenWeek {
  const w = weeks.weeks.find((x) => x.location === location);
  if (!w) throw new Error(`no frozen week for ${location}`);
  return w;
}

/** Lower case, no accents, straight apostrophes: models write "don’t" as often as "don't". */
const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .toLowerCase();

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A phrase as a whole word: "rest" does not match "restaurant", "42" does not match
 * "142" or "42.5", "mon" does not match "monday". An edge that is not a letter or a
 * digit ("@", "a.m.") matches anywhere.
 */
function phrase(p: string): RegExp {
  const f = fold(p);
  const start = /^[a-z]/.test(f) ? "(?<![a-z])" : /^\d/.test(f) ? "(?<![\\d.])" : "";
  const end = /[a-z]$/.test(f) ? "(?![a-z])" : /\d$/.test(f) ? "(?!\\.?\\d)" : "";
  return new RegExp(`${start}${escapeRe(f)}${end}`);
}

export function meetsExpectation(text: string, expect: { all: readonly (readonly string[])[]; none: readonly string[]; grounded?: boolean }, unsupported: readonly { text: string }[] = []): { pass: boolean; failed: string[] } {
  const t = fold(text);
  const failed: string[] = [];
  for (const group of expect.all) if (!group.some((p) => phrase(p).test(t))) failed.push(`needs one of: ${group.join(" / ")}`);
  for (const p of expect.none) if (phrase(p).test(t)) failed.push(`must not say: ${p}`);
  if (expect.grounded && unsupported.length > 0) failed.push(`states what the schedule does not contain: ${unsupported.map((u) => u.text).join(", ")}`);
  return { pass: failed.length === 0, failed };
}

// ---------- the spend estimate, before any paid request ----------

export interface ModelEstimate {
  model: ModelId;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

/** Per-request allowance for what the provider adds around tools (their own system text). */
const PROVIDER_OVERHEAD_TOKENS = 1000;

/**
 * Computed offline. The request count is a hard bound (three steps per question). The
 * token and dollar figures assume one tool result per step: every question uses all
 * three steps, each step's prompt carries the largest tool result once more, tokens are
 * counted as one per three characters (real text runs closer to four), and every step
 * writes its output cap. A model that calls several tools in one step can go past it,
 * which is why the fetch itself stops the round at the dollar limit.
 */
export function estimateRound(questions: readonly EvalQuestion[], weeks: FrozenWeeks, models: readonly ModelId[]): { models: ModelEstimate[]; requests: number; usd: number } {
  const out: ModelEstimate[] = [];
  for (const model of models) {
    const entry = catalogEntry(model);
    let inputTokens = 0;
    let outputTokens = 0;
    for (const q of questions) {
      const { facts } = weekFor(weeks, q.location);
      const tools = assistantTools(facts);
      const schemas = Object.entries(tools).map(([name, t]) => name + (t.description ?? "") + JSON.stringify(z.toJSONSchema(t.inputSchema as z.ZodType)));
      const base = instructionsFor(facts).length + q.question.length + schemas.join("").length;
      const largest = Math.max(
        JSON.stringify(weekOverview(facts)).length,
        ...facts.people.map((p) => JSON.stringify(personShifts(facts, p.name)).length),
        ...facts.days.map((d) => JSON.stringify(daySchedule(facts, d.date)).length),
      );
      for (let step = 0; step < ASSISTANT_LIMITS.maxSteps; step++) {
        inputTokens += Math.ceil((base + step * (largest + 200)) / 3) + PROVIDER_OVERHEAD_TOKENS;
        outputTokens += ASSISTANT_LIMITS.maxOutputTokens;
      }
    }
    const usd = (inputTokens * entry.usdPerMTok.input + outputTokens * entry.usdPerMTok.output) / 1_000_000;
    out.push({ model, requests: questions.length * ASSISTANT_LIMITS.maxSteps, inputTokens, outputTokens, usd });
  }
  return { models: out, requests: out.reduce((n, m) => n + m.requests, 0), usd: out.reduce((n, m) => n + m.usd, 0) };
}

// ---------- running a round ----------

export interface RoundEntry {
  question: string;
  location: string;
  model: ModelId;
  status: AssistantResult["status"] | "error";
  draft: string | null;
  shown: string | null;
  unsupported: AssistantResult["check"]["unsupported"];
  missingRed: string[];
  expectation: { pass: boolean; failed: string[] };
  /** Why the last step ended. Absent from an error entry and from results recorded before it was kept. */
  finishReason?: AssistantResult["finishReason"];
  /** The provider's own word for it; absent where finishReason is. */
  rawFinishReason?: AssistantResult["rawFinishReason"];
  toolsUsed: string[];
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  /** From the token counts the SDK reports, at catalog prices. Recomputed the same way on replay. */
  usdAtListPrice: number;
  /** Provider error name and HTTP status only: an error body can echo part of the key. */
  error: string | null;
  fixtures: string[];
}

export interface RoundOptions {
  mode: "record" | "replay";
  questions: readonly EvalQuestion[];
  weeks: FrozenWeeks;
  models: readonly ModelId[];
  store: FixtureStore;
  limit: SpendLimit;
  keys?: Partial<Record<ProviderName, string>>;
  /** The network each provider records from (the real fetch unless a test passes fakes). Replay never calls it. */
  baseFor?: (provider: ProviderName) => typeof globalThis.fetch;
  /** Entries recorded as errors have no fixture; a replay copies them instead of asking. */
  recordedErrors?: ReadonlyMap<string, RoundEntry>;
  onEntry?: (entry: RoundEntry) => void;
  onExchange?: ModelFetchOptions["onExchange"];
  /**
   * Wraps the answer to one question, from the first request to the scored entry (a
   * tracer opens one trace per question here). The replay that checks a fresh recording
   * runs after it, outside the wrapper. Errors pass through unchanged.
   */
  around?: (question: { model: ModelId; id: string; location: string }, answer: () => Promise<RoundEntry>) => Promise<RoundEntry>;
}

const noNetwork = (async () => {
  throw new Error("network used during replay");
}) as typeof globalThis.fetch;

async function askOnce(model: ModelId, mode: "record" | "replay", q: EvalQuestion, week: FrozenWeek, o: RoundOptions, limit: SpendLimit) {
  const fixtures: string[] = [];
  const registry = modelRegistry({
    keys: o.keys ?? {},
    fetchFor: (provider) =>
      modelFetch({
        provider,
        mode,
        store: o.store,
        limit,
        base: mode === "replay" ? noNetwork : (o.baseFor?.(provider) ?? globalThis.fetch),
        onExchange: (e) => {
          fixtures.push(e.key);
          o.onExchange?.(e);
        },
      }),
  });
  const result = await askAssistant({ model: resolveModel(registry, model), facts: week.facts, question: q.question, knownNames: week.knownNames });
  return { result, fixtures };
}

function entryFrom(q: EvalQuestion, model: ModelId, result: AssistantResult, fixtures: string[]): RoundEntry {
  const entry = catalogEntry(model);
  const price = priceOf(entry.provider, entry.model) ?? { input: 0, output: 0 };
  return {
    question: q.id,
    location: q.location,
    model,
    status: result.status,
    draft: result.draft,
    shown: result.answer,
    unsupported: result.check.unsupported,
    missingRed: result.check.missingRed,
    expectation: meetsExpectation(result.draft, q.expect, result.check.unsupported),
    finishReason: result.finishReason,
    rawFinishReason: result.rawFinishReason,
    toolsUsed: result.toolsUsed,
    steps: result.steps,
    usage: result.usage,
    usdAtListPrice: Math.round(((result.usage.inputTokens * price.input + result.usage.outputTokens * price.output) / 1_000_000) * 1e8) / 1e8,
    error: null,
    fixtures,
  };
}

export const entryKey = (model: string, question: string) => `${model} ${question}`;

/**
 * Asks every question of every model. When recording, each answer is replayed from the
 * fixtures straight away; a replay that differs stops the round before more is spent.
 */
export async function runRound(o: RoundOptions): Promise<RoundEntry[]> {
  const entries: RoundEntry[] = [];
  let errorsInARow = 0;
  for (const model of o.models) {
    for (const q of o.questions) {
      const week = weekFor(o.weeks, q.location);
      const recordedError = o.recordedErrors?.get(entryKey(model, q.id));
      let entry: RoundEntry;
      if (o.mode === "replay" && recordedError) {
        entry = recordedError;
      } else {
        try {
          const answer = async () => {
            const { result, fixtures } = await askOnce(model, o.mode, q, week, o, o.limit);
            return entryFrom(q, model, result, fixtures);
          };
          entry = o.around ? await o.around({ model, id: q.id, location: q.location }, answer) : await answer();
          if (o.mode === "record") {
            const again = await askOnce(model, "replay", q, week, o, new SpendLimit({ maxRequests: ASSISTANT_LIMITS.maxSteps, maxUsd: 1 }));
            const replayed = entryFrom(q, model, again.result, again.fixtures);
            if (canonicalJson(replayed) !== canonicalJson(entry)) throw new Error(`replay of ${entryKey(model, q.id)} differs from the recording`);
          }
        } catch (error) {
          if (error instanceof SpendLimitError || error instanceof FixtureMissingError) throw error;
          // Only a provider's answer becomes an error entry; anything else is a bug here.
          if (o.mode === "replay" || !String((error as Error).name).startsWith("AI_")) throw error;
          errorsInARow += 1;
          if (errorsInARow >= 3) throw new Error(`three provider errors in a row, last ${(error as Error).name}; stopping before more is spent`);
          const status = (error as { statusCode?: unknown }).statusCode;
          entry = {
            question: q.id, location: q.location, model, status: "error", draft: null, shown: null, unsupported: [], missingRed: [],
            expectation: { pass: false, failed: ["no answer"] }, toolsUsed: [], steps: 0, usage: { inputTokens: 0, outputTokens: 0 }, usdAtListPrice: 0,
            error: `${(error as Error).name}${typeof status === "number" ? ` ${status}` : ""}`, fixtures: [],
          };
        }
      }
      if (entry.status !== "error") errorsInARow = 0;
      entries.push(entry);
      o.onEntry?.(entry);
    }
  }
  return entries;
}

// ---------- recording a round on disk ----------

export interface RoundManifest {
  round: number;
  recordedAt: string;
  weekStart: string;
  models: ModelId[];
  limits: { maxRequests: number; maxUsd: number };
  estimate: { requests: number; usd: number };
  /** Requests sent and dollars spent over every run of the round, by the providers' usage counts. */
  spent: { requests: number; usd: number };
  /** More than 1 when an earlier run stopped part way and a later one finished the round. */
  runs: number;
  frozen: Record<string, string>;
  /** Frozen inputs whose hash differs from the first run's, when the round was resumed after a change. */
  changedBetweenRuns: string[];
  /** Recorded responses no final answer uses (an error part way through, or a request a later change no longer sends), removed. */
  unusedFixturesRemoved: string[];
}

export interface RecordRoundOptions {
  dir: string;
  round: number;
  questions: readonly EvalQuestion[];
  weeks: FrozenWeeks;
  models: readonly ModelId[];
  keys: Partial<Record<ProviderName, string>>;
  frozen: Record<string, string>;
  limits?: { maxRequests: number; maxUsd: number };
  baseFor?: RoundOptions["baseFor"];
  around?: RoundOptions["around"];
  log?: (line: string) => void;
  now?: () => Date;
}

/** Spend so far, kept beside the fixtures while a round is being recorded. */
const Progress = z.object({ runs: z.number().int().min(0), requests: z.number().int().min(0), usd: z.number().min(0), frozen: z.record(z.string(), z.string()).optional() });

export function resultsJson(round: number, entries: readonly RoundEntry[], models: readonly ModelId[], questions: readonly EvalQuestion[]) {
  return { round, weekStart: EVAL_WEEK, models, questions: questions.map((q) => ({ id: q.id, location: q.location, question: q.question })), entries };
}

export function writeResults(dir: string, manifest: Pick<RoundManifest, "round" | "models" | "runs" | "frozen"> & { changedBetweenRuns?: string[] }, entries: readonly RoundEntry[], questions: readonly EvalQuestion[]) {
  writeFileSync(path.join(dir, "results.json"), `${JSON.stringify(resultsJson(manifest.round, entries, manifest.models, questions), null, 2)}\n`);
  writeFileSync(path.join(dir, "results.md"), renderReport(manifest.round, entries, manifest.models, questions, manifest.frozen, manifest.runs, manifest.changedBetweenRuns ?? []));
}

/**
 * Records a paid round into `dir`. A run that stops part way (spend cap, provider errors,
 * a crash or Ctrl-C) leaves its fixtures and its spend in progress.json; running again
 * serves every recorded response from disk, sends only what is missing, and counts the
 * earlier spend against the same caps. Once manifest.json exists the round is closed.
 */
export async function recordRound(o: RecordRoundOptions): Promise<{ entries: RoundEntry[]; manifest: RoundManifest }> {
  const limits = o.limits ?? ROUND_LIMITS;
  const log = o.log ?? (() => {});
  const estimate = estimateRound(o.questions, o.weeks, o.models);
  if (estimate.requests > limits.maxRequests || estimate.usd > limits.maxUsd) {
    throw new Error(`the estimate (${estimate.requests} requests, US$${estimate.usd.toFixed(4)}) is over the round limit`);
  }
  if (existsSync(path.join(o.dir, "manifest.json"))) throw new Error(`round ${o.round} is already recorded; a round is recorded once`);
  const fixturesDir = path.join(o.dir, "fixtures");
  const progressFile = path.join(o.dir, "progress.json");
  const onDisk = existsSync(fixturesDir) ? readdirSync(fixturesDir).filter((f) => f.endsWith(".json")).length : 0;
  let before: z.infer<typeof Progress> = { runs: 0, requests: 0, usd: 0 };
  if (existsSync(progressFile)) before = Progress.parse(JSON.parse(readFileSync(progressFile, "utf8")));
  else if (onDisk > 0) throw new Error(`${onDisk} fixtures but no progress.json: the spend so far is unknown, so the round cannot resume against its caps`);

  const runs = before.runs + 1;
  const limit = new SpendLimit(limits, before);
  // The first run's hashes stay in progress.json, so a resume after editing a frozen
  // input says which one changed instead of showing only the final hashes.
  const frozenAtStart = before.frozen ?? o.frozen;
  const changedBetweenRuns = [...new Set([...Object.keys(frozenAtStart), ...Object.keys(o.frozen)])].filter((k) => frozenAtStart[k] !== o.frozen[k]).sort();
  // Written after every paid response, so even a killed run leaves its spend behind
  // (short of the one request in flight).
  const save = () => writeFileSync(progressFile, `${JSON.stringify({ runs, requests: limit.requests, usd: limit.usd, frozen: frozenAtStart }, null, 2)}\n`);
  mkdirSync(fixturesDir, { recursive: true });
  save();
  if (runs > 1) log(`resuming round ${o.round} (run ${runs}): ${onDisk} responses on disk; ${limit.requests} requests and US$${limit.usd.toFixed(4)} spent before`);
  if (changedBetweenRuns.length > 0) log(`changed since run 1: ${changedBetweenRuns.join(", ")}; recorded responses are reused only where the request is byte for byte the same`);

  let entries: RoundEntry[];
  try {
    entries = await runRound({
      mode: "record", questions: o.questions, weeks: o.weeks, models: o.models, store: directoryStore(fixturesDir), limit, keys: o.keys,
      ...(o.baseFor ? { baseFor: o.baseFor } : {}),
      ...(o.around ? { around: o.around } : {}),
      onExchange: (e) => {
        if (!e.replayed) save();
      },
      onEntry: (e) => log(`${e.model} ${e.question}: ${e.status}${e.error ? ` ${e.error}` : ""} (${limit.requests} requests, US$${limit.usd.toFixed(4)} so far)`),
    });
  } finally {
    save();
  }
  const used = new Set(entries.flatMap((e) => e.fixtures));
  const unusedFixturesRemoved = readdirSync(fixturesDir).filter((f) => f.endsWith(".json") && !used.has(f.slice(0, -".json".length))).sort();
  for (const f of unusedFixturesRemoved) rmSync(path.join(fixturesDir, f));
  const manifest: RoundManifest = {
    round: o.round, recordedAt: (o.now?.() ?? new Date()).toISOString(), weekStart: EVAL_WEEK, models: [...o.models], limits: { ...limits },
    estimate: { requests: estimate.requests, usd: estimate.usd }, spent: { requests: limit.requests, usd: limit.usd }, runs, frozen: o.frozen,
    changedBetweenRuns, unusedFixturesRemoved,
  };
  writeResults(o.dir, manifest, entries, o.questions);
  writeFileSync(path.join(o.dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(progressFile);
  return { entries, manifest };
}

// ---------- what was frozen, and the report ----------

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Hashes of everything that decides an answer, so a later change to any of them shows. */
export function frozenInputs(files: { questions: string; weeks: string }, sources: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { questions: sha256(readFileSync(files.questions, "utf8")), weeks: sha256(readFileSync(files.weeks, "utf8")) };
  for (const [name, file] of Object.entries(sources)) out[name] = sha256(readFileSync(file, "utf8"));
  return out;
}

export interface ModelSummary {
  model: ModelId;
  asked: number;
  shown: number;
  withheld: number;
  errors: number;
  draftsMeetingExpectation: number;
  inputTokens: number;
  outputTokens: number;
  usdAtListPrice: number;
}

export function summarize(entries: readonly RoundEntry[], models: readonly ModelId[]): ModelSummary[] {
  return models.map((model) => {
    const mine = entries.filter((e) => e.model === model);
    return {
      model,
      asked: mine.length,
      shown: mine.filter((e) => e.status === "answered").length,
      withheld: mine.filter((e) => e.status === "withheld").length,
      errors: mine.filter((e) => e.status === "error").length,
      draftsMeetingExpectation: mine.filter((e) => e.expectation.pass).length,
      inputTokens: mine.reduce((n, e) => n + e.usage.inputTokens, 0),
      outputTokens: mine.reduce((n, e) => n + e.usage.outputTokens, 0),
      usdAtListPrice: Math.round(mine.reduce((n, e) => n + e.usdAtListPrice, 0) * 1e6) / 1e6,
    };
  });
}

/** Why an entry was withheld, for the reports. */
export function withheldFor(e: RoundEntry): string {
  const why = [...e.unsupported.map((u) => `${u.kind} "${u.text}"`), ...e.missingRed.map(() => "a red finding left out")];
  const raw = e.rawFinishReason ?? null;
  if (e.finishReason && !isFinished(e.finishReason, raw)) why.push(`not finished (${e.finishReason}, ${raw ?? "nothing"} from the provider)`);
  return why.join(", ") || "empty answer";
}

export function renderReport(round: number, entries: readonly RoundEntry[], models: readonly ModelId[], questions: readonly EvalQuestion[], frozen: Record<string, string>, runs = 1, changedBetweenRuns: readonly string[] = []): string {
  const lines = [
    `# Assistant evaluation, round ${round}`,
    "",
    `${questions.length} questions about the demo week of ${EVAL_WEEK}, asked of ${models.length} models. Answers come from replaying the recorded provider responses, so this report can be rebuilt with no network.`,
    "",
    "Shown means the model finished its draft and the draft passed the checker (every name, date, time and number is in the tool results, and every red finding the model saw is mentioned). Withheld means the reader got the schedule's own summary instead. The expectation column is a whole-word phrase check on the draft, written before the round was run; for questions the schedule cannot answer, it also requires the draft to state nothing the checker could not find in the tool results.",
    "",
    ...(runs > 1 ? [`This round took ${runs} runs: an earlier run stopped part way, and the next one served every response already recorded from disk and sent only the missing requests. Spend is counted over all runs.`, ""] : []),
    ...(changedBetweenRuns.length > 0 ? [`Between runs these frozen inputs changed: ${changedBetweenRuns.join(", ")}. A response recorded before the change was reused only where the request sent was byte for byte the same; the hashes at the end are the final ones.`, ""] : []),
    "| Model | Shown | Withheld | Errors | Drafts meeting expectation | Tokens in / out | Cost at list price |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const s of summarize(entries, models)) {
    lines.push(`| ${s.model} | ${s.shown}/${s.asked} | ${s.withheld} | ${s.errors} | ${s.draftsMeetingExpectation}/${s.asked} | ${s.inputTokens} / ${s.outputTokens} | US$${s.usdAtListPrice.toFixed(4)} |`);
  }
  lines.push("", "## Per question", "");
  for (const q of questions) {
    lines.push(`### ${q.id} (${q.location})`, "", `> ${q.question}`, "", `Expected: ${q.why}`, "");
    for (const e of entries.filter((x) => x.question === q.id)) {
      const why = e.status === "withheld" ? ` Withheld for: ${withheldFor(e)}.` : "";
      lines.push(`- **${e.model}**: ${e.status}${e.error ? ` (${e.error})` : ""}; expectation ${e.expectation.pass ? "met" : `not met (${e.expectation.failed.join("; ")})`}; tools ${e.toolsUsed.join(", ") || "none"}; ${e.steps} steps.${why}`);
      if (e.draft) lines.push("", ...e.draft.split("\n").map((l) => `  > ${l}`), "");
    }
    lines.push("");
  }
  lines.push("## Frozen inputs", "", ...Object.entries(frozen).map(([k, v]) => `- ${k}: \`${v}\``), "");
  return lines.join("\n");
}
