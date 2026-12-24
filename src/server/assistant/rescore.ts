import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ASSISTANT_LIMITS, PROVIDER_OPTIONS } from "./answer.ts";
import { entryKey, EVAL_WEEK, frozenInputs, runRound, summarize, withheldFor, writeResults, type EvalQuestion, type FrozenWeeks, type RoundEntry, type RoundManifest, type RoundOptions } from "./eval.ts";
import { directoryStore, SpendLimit } from "./model-fetch.ts";
import type { ModelId } from "./models.ts";

/** The files whose hashes a round records: what was asked, of which week, and the code that asks and scores. */
export const FROZEN_SOURCES = ["answer", "checker", "facts", "tools", "models", "eval"] as const;
export const EVAL_ROOT = path.resolve(import.meta.dirname, "../../../eval/assistant");

/**
 * The frozen week a round was asked about. Rounds 1 and 2 keep the one they were recorded
 * on, from before the facts carried the coverage rows: with those rows in the tool results
 * their recorded requests would no longer match.
 */
export function weeksFile(round: number, root = EVAL_ROOT): string {
  return path.join(root, round <= 2 ? `week-${EVAL_WEEK}.json` : `week-${EVAL_WEEK}-coverage.json`);
}

export function currentFrozen(round: number, root = EVAL_ROOT): Record<string, string> {
  return frozenInputs(
    { questions: path.join(root, "questions.json"), weeks: weeksFile(round, root) },
    Object.fromEntries(FROZEN_SOURCES.map((n) => [n, path.join(import.meta.dirname, `${n}.ts`)])),
  );
}

export interface ChangedInput {
  input: string;
  recorded: string | null;
  now: string | null;
}

/** One re-score: why it was run and what had changed since the scoring before it. */
export interface RescoreStep {
  reason: string;
  changed: ChangedInput[];
}

/** The recorded responses scored again by the current code, kept beside the round's own results. */
export interface Rescore {
  round: number;
  /** Every re-score in order; a new one is appended, never written over an earlier reason. */
  history: RescoreStep[];
  frozen: Record<string, string>;
  models: ModelId[];
  entries: RoundEntry[];
}

export type ReplayOutcome =
  | { kind: "rewritten"; entries: RoundEntry[] }
  | { kind: "rescored"; entries: RoundEntry[]; rescore: Rescore }
  /** The inputs match the last re-score and the responses still score as it says; nothing written. */
  | { kind: "verified"; entries: RoundEntry[]; rescore: Rescore };

function diff(before: Record<string, string>, now: Record<string, string>): ChangedInput[] {
  return [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .sort()
    .filter((k) => before[k] !== now[k])
    .map((k) => ({ input: k, recorded: before[k] ?? null, now: now[k] ?? null }));
}

export const REQUEST_SETTINGS = [
  `at most ${ASSISTANT_LIMITS.maxSteps} steps and ${ASSISTANT_LIMITS.maxOutputTokens} output tokens per step, no retries`,
  "anthropic: no reasoning options sent (provider defaults)",
  `openai: ${Object.entries(PROVIDER_OPTIONS.openai).map(([k, v]) => `${k} ${String(v)}`).join(", ")}`,
  `google: thinking level ${PROVIDER_OPTIONS.google.thinkingConfig.thinkingLevel}`,
].join("; ");

/**
 * Rebuilds a round from its fixtures with no network. When a frozen input has changed
 * since the round was recorded, results.json and results.md are left as recorded and the
 * new scores go to rescored.json and rescored.md, with the reason and the changed hashes.
 * When the inputs match the last re-score, the replay only confirms it.
 */
export async function replayRound(o: { dir: string; round: number; questions: readonly EvalQuestion[]; weeks: FrozenWeeks; frozen: Record<string, string>; reason?: string; around?: RoundOptions["around"] }): Promise<ReplayOutcome> {
  const recorded = JSON.parse(readFileSync(path.join(o.dir, "results.json"), "utf8")) as { models: ModelId[]; entries: RoundEntry[] };
  const manifest = JSON.parse(readFileSync(path.join(o.dir, "manifest.json"), "utf8")) as RoundManifest;
  const changed = diff(manifest.frozen, o.frozen);
  const rescoredFile = path.join(o.dir, "rescored.json");
  const previous = changed.length > 0 && existsSync(rescoredFile) ? (JSON.parse(readFileSync(rescoredFile, "utf8")) as Rescore) : null;
  const sinceLast = previous ? diff(previous.frozen, o.frozen) : changed;
  const reason = o.reason?.trim() ?? "";
  if (changed.length > 0 && sinceLast.length > 0 && !reason) {
    const where = previous ? `since the last re-score: ${sinceLast.map((c) => c.input).join(", ")}` : `since round ${o.round} was recorded: ${changed.map((c) => c.input).join(", ")}`;
    throw new Error(
      `changed ${where}. results.json and results.md stay as recorded; ` +
        `to score the recorded responses with the current code, pass --reason "<what changed and why>" and the scores go to rescored.json and rescored.md`,
    );
  }
  const errors = new Map(recorded.entries.filter((e) => e.status === "error").map((e) => [entryKey(e.model, e.question), e]));
  const entries = await runRound({ mode: "replay", questions: o.questions, weeks: o.weeks, models: recorded.models, store: directoryStore(path.join(o.dir, "fixtures")), limit: new SpendLimit({ maxRequests: 10_000, maxUsd: 1 }), recordedErrors: errors, ...(o.around ? { around: o.around } : {}) });
  if (changed.length === 0) {
    writeResults(o.dir, { round: o.round, models: recorded.models, runs: manifest.runs ?? 1, frozen: manifest.frozen, changedBetweenRuns: manifest.changedBetweenRuns ?? [] }, entries, o.questions);
    return { kind: "rewritten", entries };
  }
  if (previous && sinceLast.length === 0) {
    if (!isDeepStrictEqual(entries, previous.entries)) throw new Error(`the recorded responses no longer score as rescored.json says, though no frozen input changed since it was written`);
    return { kind: "verified", entries, rescore: previous };
  }
  const rescore: Rescore = { round: o.round, history: [...(previous?.history ?? []), { reason, changed: sinceLast }], frozen: o.frozen, models: recorded.models, entries };
  writeFileSync(rescoredFile, `${JSON.stringify(rescore, null, 2)}\n`);
  writeFileSync(path.join(o.dir, "rescored.md"), renderRescore(rescore, recorded.entries, o.questions, manifest.frozen));
  return { kind: "rescored", entries, rescore };
}

const short = (h: string | null) => (h ? h.slice(0, 12) : "none");
const outcome = (e: RoundEntry) => {
  const why = e.status === "withheld" ? ` (${withheldFor(e)})` : "";
  return `${e.status}${why}; expectation ${e.expectation.pass ? "met" : `not met: ${e.expectation.failed.join("; ")}`}`;
};

export function renderRescore(r: Rescore, recorded: readonly RoundEntry[], questions: readonly EvalQuestion[], recordedFrozen: Record<string, string>): string {
  const before = new Map(summarize(recorded, r.models).map((s) => [s.model, s]));
  const after = summarize(r.entries, r.models);
  const was = new Map(recorded.map((e) => [entryKey(e.model, e.question), e]));
  const moved = r.entries.filter((e) => {
    const b = was.get(entryKey(e.model, e.question));
    return !b || b.status !== e.status || b.expectation.pass !== e.expectation.pass || b.expectation.failed.join("\n") !== e.expectation.failed.join("\n");
  });
  const arrow = (a: number, b: number) => (a === b ? String(b) : `${a} → ${b}`);
  const lines = [
    `# Assistant evaluation, round ${r.round}, re-scored`,
    "",
    `The model responses are the ones recorded in round ${r.round}; nothing was sent to a provider again. They were scored again by later code, ${r.history.length === 1 ? "once" : `${r.history.length} times`}, for these reasons:`,
    "",
    ...r.history.flatMap((h, i) => [`${i + 1}. ${h.reason} (changed: ${h.changed.map((c) => `${c.input} ${short(c.recorded)} → ${short(c.now)}`).join(", ")})`, ""]),
    "Changed since the round was recorded (hash then, hash now):",
    "",
    ...diff(recordedFrozen, r.frozen).map((c) => `- ${c.input}: ${short(c.recorded)} → ${short(c.now)}`),
    "",
    "results.md keeps the scores as recorded. Request settings, unchanged by this: " + `${REQUEST_SETTINGS}.`,
    "",
    "| Model | Shown | Withheld | Drafts meeting expectation |",
    "|---|---|---|---|",
    ...after.map((s) => {
      const b = before.get(s.model);
      return `| ${s.model} | ${arrow(b?.shown ?? 0, s.shown)}/${s.asked} | ${arrow(b?.withheld ?? 0, s.withheld)} | ${arrow(b?.draftsMeetingExpectation ?? 0, s.draftsMeetingExpectation)}/${s.asked} |`;
    }),
    "",
    "## Entries whose score changed",
    "",
  ];
  if (moved.length === 0) lines.push("None: every entry scored the same as recorded.", "");
  for (const e of moved) {
    const q = questions.find((x) => x.id === e.question);
    const b = was.get(entryKey(e.model, e.question));
    lines.push(`### ${e.question} (${e.location}), ${e.model}`, "", `- Recorded: ${b ? outcome(b) : "not recorded"}`, `- Now: ${outcome(e)}`, "");
    if (q) lines.push(`Question: ${q.question}`, "");
    if (e.draft) lines.push(...e.draft.split("\n").map((l) => `> ${l}`), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
