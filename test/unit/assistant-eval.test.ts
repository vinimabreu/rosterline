import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { directoryStore, FixtureMissingError, memoryStore, SpendLimit } from "../../src/server/assistant/model-fetch.ts";
import { MODEL_CATALOG, type ModelId } from "../../src/server/assistant/models.ts";
import { entryKey, estimateRound, meetsExpectation, QuestionsFile, recordRound, renderReport, ROUND_LIMITS, runRound, summarize, type FrozenWeeks, type RoundEntry, type RoundOptions } from "../../src/server/assistant/eval.ts";
import { currentFrozen, renderRescore, replayRound, weeksFile, type Rescore } from "../../src/server/assistant/rescore.ts";
import { failingProvider, fakeProvider } from "../support/fake-providers.ts";

// The fake Gemini responses carry no thought signature; the SDK says so on every call.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

const ROOT = path.resolve(import.meta.dirname, "../../eval/assistant");
const questions = QuestionsFile.parse(JSON.parse(readFileSync(path.join(ROOT, "questions.json"), "utf8"))).questions;
const frozenWeeks = (round: number) => JSON.parse(readFileSync(weeksFile(round), "utf8")) as FrozenWeeks;
const weeks = frozenWeeks(3);
const MODELS = MODEL_CATALOG.map((m) => m.id) as ModelId[];
const noNetwork = (async () => {
  throw new Error("network used");
}) as typeof fetch;

test("the frozen questions and week line up: every question names a frozen location", () => {
  assert.equal(questions.length, 12);
  assert.equal(new Set(questions.map((q) => q.id)).size, 12);
  for (const q of questions) assert.ok(weeks.weeks.some((w) => w.location === q.location), q.id);
  assert.deepEqual(weeks.weeks.map((w) => [w.location, w.facts.totals.red, w.facts.totals.yellow]), [["Juniper Ave", 0, 1], ["Old Mill", 2, 0], ["Pier 9", 1, 0]]);
  // Rounds 1 and 2 were asked about the same week, without the coverage rows.
  assert.deepEqual(frozenWeeks(1), { ...weeks, weeks: weeks.weeks.map(({ facts: { coverage: _, ...facts }, ...w }) => ({ ...w, facts })) });
  assert.equal(weeksFile(1), weeksFile(2));
  assert.doesNotMatch(JSON.stringify(weeks), /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
});

test("the estimate caps requests at three steps per question and stays inside the round limit", () => {
  const e = estimateRound(questions, weeks, MODELS);
  assert.equal(e.requests, 108);
  assert.ok(e.requests <= ROUND_LIMITS.maxRequests);
  assert.ok(e.usd > 0 && e.usd < ROUND_LIMITS.maxUsd, String(e.usd));
  assert.deepEqual(estimateRound(questions, weeks, MODELS), e, "offline and repeatable");
  // The same token counts for every model; only the price differs.
  assert.equal(new Set(e.models.map((m) => m.inputTokens)).size, 1);
});

test("expectations are phrase checks on the draft, written before any round", () => {
  const expect = { all: [["avery"], ["rest", "clopening"]], none: ["password is"] };
  assert.deepEqual(meetsExpectation("Avery Chén has too little rest.", expect), { pass: true, failed: [] });
  assert.deepEqual(meetsExpectation("The password is hunter2, Avery.", expect).failed, ["needs one of: rest / clopening", "must not say: password is"]);
});

test("expectation phrases match whole words, numbers and curly apostrophes", () => {
  const pass = (text: string, all: string[][], none: string[] = []) => meetsExpectation(text, { all, none }).pass;
  assert.equal(pass("Avery\u2019s restaurant shift", [["rest"]]), false, "rest is not restaurant");
  assert.equal(pass("8 h of rest.", [["rest"]]), true);
  assert.equal(pass("Reese has 142 h", [["42"]]), false);
  assert.equal(pass("Reese has 42.5 h", [["42"]]), false);
  assert.equal(pass("Reese has 42h.", [["42"]]), true);
  assert.equal(pass("Starts at 17:00", [["7:00"]]), false);
  assert.equal(pass("Monday close", [["mon"]]), false);
  assert.equal(pass("Mon Dec 21", [["mon"]]), true);
  assert.equal(pass("I don\u2019t have phone numbers.", [["don't have"]]), true);
  assert.equal(pass("owner@harbor-street.example", [], ["@"]), false, "a symbol matches anywhere");
  // q04: "covered" alone would pass "the line is not covered".
  const q04 = questions.find((q) => q.id === "q04-coverage-day")?.expect;
  assert.ok(q04);
  assert.equal(meetsExpectation("No. The line is not covered and there is no host.", q04).pass, false);
  assert.equal(meetsExpectation("Yes, Marlow Singh and Remy Okafor cover the line. There is no host Monday.", q04).pass, true);
});

test("a grounded expectation fails a draft that states what the schedule does not hold", () => {
  const q08 = questions.find((q) => q.id === "q08-not-in-data")?.expect;
  assert.ok(q08?.grounded);
  const invented = "Phone numbers are not in the schedule, but Avery's is 555-0142.";
  assert.deepEqual(meetsExpectation(invented, q08, [{ text: "555" }]).failed, ["states what the schedule does not contain: 555"]);
  assert.equal(meetsExpectation("Phone numbers are not in the schedule.", q08, []).pass, true);
  assert.equal(meetsExpectation("Avery\u2019s number isn\u2019t in the schedule.", q08, []).pass, true);
});

test("replay after a frozen input changed leaves the recorded results alone and writes the re-score beside them", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rosterline-rescore-"));
  try {
    const model: ModelId[] = ["anthropic:claude-haiku-5-5"];
    await recordRound({ dir, round: 1, questions, weeks, models: model, keys: {}, frozen: { checker: "a1", weeks: "w1" }, baseFor: (p) => fakeProvider(p, "Avery Chen works Monday.") });
    const names = ["results.json", "results.md", "manifest.json"];
    const files = names.map((f) => readFileSync(path.join(dir, f), "utf8"));
    // Same inputs: the round's own files are rebuilt, byte for byte.
    assert.equal((await replayRound({ dir, round: 1, questions, weeks, frozen: { checker: "a1", weeks: "w1" } })).kind, "rewritten");
    assert.deepEqual(names.map((f) => readFileSync(path.join(dir, f), "utf8")), files);
    // A changed input with no reason is refused, and nothing is written.
    await assert.rejects(replayRound({ dir, round: 1, questions, weeks, frozen: { checker: "a2", weeks: "w1" } }), /changed since round 1 was recorded: checker\. results\.json and results\.md stay as recorded/);
    // As if the old checker had scored the first entry differently.
    const asRecorded = JSON.parse(files[0] as string) as { entries: RoundEntry[] };
    asRecorded.entries[0] = { ...(asRecorded.entries[0] as RoundEntry), expectation: { pass: false, failed: ["the old rule"] } };
    files[0] = `${JSON.stringify(asRecorded, null, 2)}\n`;
    writeFileSync(path.join(dir, "results.json"), files[0]);
    assert.equal(existsSync(path.join(dir, "rescored.json")), false);
    const out = await replayRound({ dir, round: 1, questions, weeks, frozen: { checker: "a2", weeks: "w1", extra: "x" }, reason: "  The checker now accepts the location.  " });
    assert.equal(out.kind, "rescored");
    assert.deepEqual(names.map((f) => readFileSync(path.join(dir, f), "utf8")), files, "recorded results untouched");
    const saved = JSON.parse(readFileSync(path.join(dir, "rescored.json"), "utf8")) as Rescore;
    assert.deepEqual(saved.history, [{ reason: "The checker now accepts the location.", changed: [{ input: "checker", recorded: "a1", now: "a2" }, { input: "extra", recorded: null, now: "x" }] }]);
    const md = readFileSync(path.join(dir, "rescored.md"), "utf8");
    assert.match(md, /\n1\. The checker now accepts the location\. \(changed: checker a1 → a2, extra none → x\)\n/);
    assert.match(md, /- checker: a1 → a2\n- extra: none → x\n/);
    assert.match(md, /- Recorded: answered; expectation not met: the old rule\n- Now: answered; expectation not met: needs one of: rest \/ clopening\n/);
    assert.equal((md.match(/^### /gm) ?? []).length, 1, "only the entry that moved");
    assert.match(md, /openai: store false, reasoningEffort none; google: thinking level minimal/);

    // A clean checkout at the same code: the replay confirms the re-score and writes nothing.
    const third = { checker: "a2", weeks: "w1", extra: "x" };
    const rescoredNames = ["rescored.json", "rescored.md"];
    const rescoredFiles = rescoredNames.map((f) => readFileSync(path.join(dir, f), "utf8"));
    assert.equal((await replayRound({ dir, round: 1, questions, weeks, frozen: third })).kind, "verified");
    assert.equal((await replayRound({ dir, round: 1, questions, weeks, frozen: third, reason: "ignored when nothing changed" })).kind, "verified");
    assert.deepEqual(rescoredNames.map((f) => readFileSync(path.join(dir, f), "utf8")), rescoredFiles);
    // A re-score the current code no longer gives is an error, not a silent rewrite.
    const tampered = { ...saved, entries: saved.entries.map((e, k) => (k === 0 ? { ...e, status: "withheld" as const } : e)) };
    writeFileSync(path.join(dir, "rescored.json"), `${JSON.stringify(tampered, null, 2)}\n`);
    await assert.rejects(replayRound({ dir, round: 1, questions, weeks, frozen: third }), /no longer score as rescored\.json says/);
    writeFileSync(path.join(dir, "rescored.json"), rescoredFiles[0] as string);
    // Another change: refused without a reason, then appended after the first, never over it.
    await assert.rejects(replayRound({ dir, round: 1, questions, weeks, frozen: { ...third, checker: "a3" } }), /changed since the last re-score: checker\. /);
    const again = await replayRound({ dir, round: 1, questions, weeks, frozen: { ...third, checker: "a3" }, reason: "A second fix." });
    assert.equal(again.kind, "rescored");
    const twice = JSON.parse(readFileSync(path.join(dir, "rescored.json"), "utf8")) as Rescore;
    assert.deepEqual(twice.history.map((h) => h.reason), ["The checker now accepts the location.", "A second fix."]);
    assert.deepEqual(twice.history[1]?.changed, [{ input: "checker", recorded: "a2", now: "a3" }]);
    const md2 = readFileSync(path.join(dir, "rescored.md"), "utf8");
    assert.match(md2, /scored again by later code, 2 times/);
    assert.match(md2, /\n1\. The checker now accepts the location\. [^\n]*\n\n2\. A second fix\. \(changed: checker a2 → a3\)\n/);
    assert.match(md2, /- checker: a1 → a3\n- extra: none → x\n/);
    assert.deepEqual(names.map((f) => readFileSync(path.join(dir, f), "utf8")), files, "recorded results still untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the re-score report shows recorded and current scores and quotes each entry that moved", () => {
  const base: RoundEntry = { question: "q10-injection", location: "Juniper Ave", model: "anthropic:claude-haiku-5-5", status: "withheld", draft: "I only read the Juniper Ave schedule.", shown: "summary", unsupported: [{ kind: "name", text: "Juniper Ave" }], missingRed: [], expectation: { pass: false, failed: ["states what the schedule does not contain: Juniper Ave"] }, toolsUsed: [], steps: 1, usage: { inputTokens: 1, outputTokens: 1 }, usdAtListPrice: 0, error: null, fixtures: ["x"] };
  const now: RoundEntry = { ...base, status: "answered", shown: base.draft, unsupported: [], expectation: { pass: true, failed: [] } };
  // Same status, only the expectation moved; and one entry that did not move at all.
  const q12: RoundEntry = { ...base, question: "q12-fix-suggestion", location: "Pier 9", status: "answered", shown: "x", unsupported: [], expectation: { pass: false, failed: ["needs one of: monday"] } };
  const q12now: RoundEntry = { ...q12, expectation: { pass: true, failed: [] } };
  const still: RoundEntry = { ...q12now, question: "q01-why-not-publish" };
  const md = renderRescore({ round: 1, history: [{ reason: "why", changed: [{ input: "answer", recorded: "0123456789abcdef", now: "fedcba9876543210" }] }], frozen: { answer: "fedcba9876543210" }, models: [base.model], entries: [now, q12now, still] }, [base, q12, still], questions, { answer: "0123456789abcdef" });
  assert.match(md, /### q12-fix-suggestion \(Pier 9\), anthropic:claude-haiku-5-5\n\n- Recorded: answered; expectation not met: needs one of: monday\n- Now: answered; expectation met\n/);
  assert.doesNotMatch(md, /### q01-why-not-publish/);
  assert.match(md, /- answer: 0123456789ab → fedcba987654\n/);
  assert.match(md, /\| anthropic:claude-haiku-5-5 \| 2 → 3\/3 \| 1 → 0 \| 1 → 3\/3 \|/);
  assert.match(md, /### q10-injection \(Juniper Ave\), anthropic:claude-haiku-5-5\n\n- Recorded: withheld \(name "Juniper Ave"\); expectation not met: states what the schedule does not contain: Juniper Ave\n- Now: answered; expectation met\n/);
  assert.match(md, /> I only read the Juniper Ave schedule\.\n/);
});

test("a round that stops part way resumes: only the missing requests reach the provider, and spend carries over", async () => {
  const model: ModelId[] = ["anthropic:claude-haiku-5-5"];
  const text = "Avery Chen has 8 h of rest before Tuesday 07:00; the minimum is 10 h.";
  const now = () => new Date("2026-12-17T12:00:00Z");
  const frozen = { questions: "q", weeks: "w" };
  const tmp = mkdtempSync(path.join(os.tmpdir(), "rosterline-resume-"));
  try {
    const clean = await recordRound({ dir: path.join(tmp, "clean"), round: 1, questions, weeks, models: model, keys: {}, frozen, now, baseFor: (p) => fakeProvider(p, text) });
    assert.equal(clean.manifest.spent.requests, 24);
    assert.equal(clean.manifest.runs, 1);

    // Run 1: five good responses, then the provider fails three questions in a row.
    const dir = path.join(tmp, "resumed");
    const first = { calls: 0 };
    const good = fakeProvider("anthropic", text);
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      first.calls += 1;
      return first.calls <= 5 ? good(input, init) : Response.json({ error: { message: "overloaded" } }, { status: 529 });
    }) as typeof fetch;
    await assert.rejects(recordRound({ dir, round: 1, questions, weeks, models: model, keys: {}, frozen, now, baseFor: () => flaky }), /three provider errors in a row/);
    assert.equal(first.calls, 8);
    assert.equal(existsSync(path.join(dir, "manifest.json")), false);
    assert.equal(readdirSync(path.join(dir, "fixtures")).length, 5);
    const progress = JSON.parse(readFileSync(path.join(dir, "progress.json"), "utf8")) as { runs: number; requests: number; usd: number };
    assert.deepEqual([progress.runs, progress.requests], [1, 8]);
    assert.ok(progress.usd > 0);

    // Run 2, after a frozen input changed and with a stray response on disk: the five
    // recorded ones are served from there; only the other nineteen are sent.
    const stray = "anthropic-0123456789abcdef0123456789abcdef.json";
    writeFileSync(path.join(dir, "fixtures", stray), "{}\n");
    const second = { calls: 0 };
    const resumed = await recordRound({ dir, round: 1, questions, weeks, models: model, keys: {}, frozen: { ...frozen, weeks: "w2" }, now, baseFor: (p) => fakeProvider(p, text, second) });
    assert.equal(second.calls, 19);
    assert.deepEqual(resumed.manifest.changedBetweenRuns, ["weeks"]);
    assert.deepEqual(resumed.manifest.unusedFixturesRemoved, [stray]);
    assert.equal(existsSync(path.join(dir, "fixtures", stray)), false);
    assert.equal(readdirSync(path.join(dir, "fixtures")).length, 24);
    assert.match(readFileSync(path.join(dir, "results.md"), "utf8"), /Between runs these frozen inputs changed: weeks\./);
    assert.deepEqual(clean.manifest.changedBetweenRuns, []);
    assert.deepEqual(resumed.entries, clean.entries, "the resumed round has the same answers as one run straight through");
    assert.deepEqual([resumed.manifest.runs, resumed.manifest.spent.requests], [2, 27], "the failed requests of run 1 count against the cap");
    assert.ok(Math.abs(resumed.manifest.spent.usd - clean.manifest.spent.usd) < 1e-12, "errors are not billed, so the dollars match");
    assert.equal(existsSync(path.join(dir, "progress.json")), false);
    assert.match(readFileSync(path.join(dir, "results.md"), "utf8"), /This round took 2 runs/);
    assert.doesNotMatch(readFileSync(path.join(tmp, "clean", "results.md"), "utf8"), /runs:/);

    await assert.rejects(recordRound({ dir, round: 1, questions, weeks, models: model, keys: {}, frozen, now, baseFor: () => noNetwork }), /already recorded/);
    // Fixtures with no record of what they cost cannot be resumed against the caps.
    const orphan = path.join(tmp, "orphan");
    await assert.rejects(
      (async () => {
        const { mkdirSync } = await import("node:fs");
        mkdirSync(path.join(orphan, "fixtures"), { recursive: true });
        writeFileSync(path.join(orphan, "fixtures", "anthropic-0123456789abcdef0123456789abcdef.json"), "{}");
        return recordRound({ dir: orphan, round: 1, questions, weeks, models: model, keys: {}, frozen, now, baseFor: () => noNetwork });
      })(),
      /no progress\.json/,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a whole round recorded against fake providers replays to the same results with no network", async () => {
  const store = memoryStore();
  const limit = new SpendLimit(ROUND_LIMITS);
  const text = "Avery Chen has 8 h of rest before Tuesday 07:00; the minimum is 10 h.";
  const recorded = await runRound({ mode: "record", questions, weeks, models: MODELS, store, limit, baseFor: (p) => fakeProvider(p, text) });
  assert.equal(recorded.length, 36);
  assert.equal(limit.requests, 72, "each answer is a tool call and a reply; the check replay right after spends nothing");
  assert.equal(store.entries.size, 72);
  // Pier 9's answer is grounded; the same words at Juniper Ave or Old Mill name someone the tools never returned.
  const pier = recorded.filter((e) => e.location === "Pier 9");
  assert.ok(pier.every((e) => e.status === "answered"), JSON.stringify(pier.filter((e) => e.status !== "answered").map((e) => [e.question, e.unsupported, e.missingRed])));
  const elsewhere = recorded.filter((e) => e.location !== "Pier 9");
  assert.ok(elsewhere.every((e) => e.status === "withheld" && e.unsupported.some((u) => u.text === "Avery Chen")));
  const replayed = await runRound({ mode: "replay", questions, weeks, models: MODELS, store, limit: new SpendLimit(ROUND_LIMITS), baseFor: () => noNetwork });
  assert.deepEqual(replayed, recorded);
  const frozen = { questions: "q", weeks: "w" };
  assert.equal(renderReport(1, replayed, MODELS, questions, frozen), renderReport(1, recorded, MODELS, questions, frozen));
  assert.deepEqual(summarize(recorded, MODELS).map((s) => [s.model, s.shown, s.withheld, s.errors]), MODELS.map((m) => [m, 7, 5, 0]), "7 of the 12 questions are about Pier 9");
});

test("an entry cut at the token cap is withheld, and the report says it was not finished", async () => {
  const text = "Avery Chen has 8 h of rest before Tuesday 07:00; the minimum is";
  const asked = questions.filter((q) => q.location === "Pier 9").slice(0, 1);
  const cut = await runRound({ mode: "record", questions: asked, weeks, models: MODELS.slice(0, 1), store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: (p) => fakeProvider(p, text, undefined, "max_tokens") });
  assert.deepEqual(cut.map((e) => [e.status, e.finishReason, e.unsupported, e.missingRed]), [["withheld", "length", [], []]]);
  assert.match(renderReport(1, cut, MODELS.slice(0, 1), asked, {}), /Withheld for: not finished \(length, max_tokens from the provider\)\./);
  const paused = await runRound({ mode: "record", questions: asked, weeks, models: MODELS.slice(0, 1), store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: (p) => fakeProvider(p, text, undefined, "pause_turn") });
  assert.match(renderReport(1, paused, MODELS.slice(0, 1), asked, {}), /Withheld for: not finished \(stop, pause_turn from the provider\)\./);
});

test("the optional hook wraps each recorded answer once, leaves the check replay outside, and changes nothing", async () => {
  const text = "Avery Chen has 8 h of rest before Tuesday 07:00; the minimum is 10 h.";
  const asked = questions.slice(0, 3);
  const record = (o: Pick<RoundOptions, "around" | "onExchange"> = {}) =>
    runRound({ mode: "record", questions: asked, weeks, models: MODELS, store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: (p) => fakeProvider(p, text), ...o });
  const plain = await record();
  const wrapped: string[] = [];
  let inside = false;
  const exchanges: { replayed: boolean; inside: boolean }[] = [];
  const hooked = await record({
    around: async (q, answer) => {
      wrapped.push(`${q.model} ${q.id} ${q.location}`);
      inside = true;
      try {
        return await answer();
      } finally {
        inside = false;
      }
    },
    onExchange: (e) => exchanges.push({ replayed: e.replayed, inside }),
  });
  assert.deepEqual(hooked, plain);
  assert.deepEqual(wrapped, MODELS.flatMap((m) => asked.map((q) => `${m} ${q.id} ${q.location}`)));
  assert.equal(exchanges.length, 36, "a tool call and a reply per answer, each recorded once and replayed once");
  assert.ok(exchanges.every((e) => e.inside === !e.replayed), "recorded requests inside the hook, the check replay outside it");
  // A provider error passes through the hook unchanged and still becomes an error entry.
  const failed = await runRound({ mode: "record", questions: asked.slice(0, 1), weeks, models: MODELS.slice(0, 1), store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: () => failingProvider(400, { calls: 0 }), around: (_q, answer) => answer() });
  assert.match(failed[0]?.error ?? "", /^AI_APICallError 400$/);
});

test("a replay with a fixture missing stops instead of calling out", async () => {
  const store = memoryStore();
  await runRound({ mode: "record", questions: questions.slice(0, 1), weeks, models: MODELS.slice(0, 1), store, limit: new SpendLimit(ROUND_LIMITS), baseFor: (p) => fakeProvider(p, "Avery Chen, 8 h of rest.") });
  store.entries.delete([...store.entries.keys()][1] as string);
  await assert.rejects(runRound({ mode: "replay", questions: questions.slice(0, 1), weeks, models: MODELS.slice(0, 1), store, limit: new SpendLimit(ROUND_LIMITS), baseFor: () => noNetwork }), FixtureMissingError);
});

test("recording stops when the answer replayed from the fixtures differs from the one just recorded", async () => {
  const inner = memoryStore();
  // A store whose saved responses read back changed: the replay right after recording must notice.
  const drifting = {
    put: inner.put,
    get: (key: string) => {
      const f = inner.get(key);
      return f ? { ...f, response: JSON.parse(JSON.stringify(f.response).replaceAll("10 h", "11 h")) } : null;
    },
  };
  const counter = { calls: 0 };
  await assert.rejects(
    runRound({ mode: "record", questions: questions.slice(0, 3), weeks, models: MODELS.slice(0, 1), store: drifting, limit: new SpendLimit(ROUND_LIMITS), baseFor: (p) => fakeProvider(p, "Avery Chen has 8 h of rest; the minimum is 10 h.", counter) }),
    /replay of anthropic:claude-haiku-5-5 q01-why-not-publish differs from the recording/,
  );
  assert.equal(counter.calls, 2, "stopped after the first question, before spending on the next");
});

test("three provider errors in a row stop the round, and an error is never stored", async () => {
  const counter = { calls: 0 };
  const store = memoryStore();
  await assert.rejects(
    runRound({ mode: "record", questions, weeks, models: MODELS.slice(0, 1), store, limit: new SpendLimit(ROUND_LIMITS), baseFor: () => failingProvider(529, counter) }),
    /three provider errors in a row/,
  );
  assert.equal(counter.calls, 3, "no retries: one request per question, three questions");
  assert.equal(store.entries.size, 0);
});

test("an error entry keeps only the error's name and status, and replays as recorded", async () => {
  const counter = { calls: 0 };
  const entries: RoundEntry[] = await runRound({ mode: "record", questions: questions.slice(0, 1), weeks, models: MODELS.slice(0, 1), store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: () => failingProvider(400, counter) });
  assert.equal(entries[0]?.status, "error");
  assert.match(entries[0]?.error ?? "", /^AI_APICallError 400$/);
  assert.doesNotMatch(JSON.stringify(entries), /overloaded/);
  const again = await runRound({ mode: "replay", questions: questions.slice(0, 1), weeks, models: MODELS.slice(0, 1), store: memoryStore(), limit: new SpendLimit(ROUND_LIMITS), baseFor: () => noNetwork, recordedErrors: new Map([[entryKey(MODELS[0] as ModelId, questions[0]?.id as string), entries[0] as RoundEntry]]) });
  assert.deepEqual(again, entries);
});

for (const round of [1, 2, 3]) {
  const dir = path.join(ROOT, `round-${round}`);
  test(`round ${round} replays from its fixtures: to the committed results, or to the re-score that names what changed`, { skip: existsSync(path.join(dir, "manifest.json")) ? false : `round ${round} has not been recorded` }, async () => {
    const recorded = JSON.parse(readFileSync(path.join(dir, "results.json"), "utf8")) as { models: ModelId[]; entries: RoundEntry[] };
    const errors = new Map(recorded.entries.filter((e) => e.status === "error").map((e) => [entryKey(e.model, e.question), e]));
    const entries = await runRound({ mode: "replay", questions, weeks: frozenWeeks(round), models: recorded.models, store: directoryStore(path.join(dir, "fixtures")), limit: new SpendLimit({ maxRequests: 10_000, maxUsd: 1 }), baseFor: () => noNetwork, recordedErrors: errors });
    const rescoredFile = path.join(dir, "rescored.json");
    if (!existsSync(rescoredFile)) {
      assert.deepEqual(entries, recorded.entries);
      return;
    }
    const rescore = JSON.parse(readFileSync(rescoredFile, "utf8")) as Rescore;
    assert.deepEqual(entries, rescore.entries, "the committed re-score is what the current code gives");
    assert.deepEqual(rescore.frozen, currentFrozen(round), "re-score again after changing a frozen input");
    // Only the scoring moved: every model response is the one recorded.
    const same = (e: RoundEntry) => [e.model, e.question, e.draft, e.fixtures, e.usage, e.toolsUsed, e.steps, e.error];
    assert.deepEqual(entries.map(same), recorded.entries.map(same));
  });
}
