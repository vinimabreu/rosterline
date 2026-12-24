# rosterline

**Shift scheduling for a restaurant group, in TypeScript end to end: Next.js and Node.js on Postgres with row-level security, Stripe subscriptions in test mode, PDF and CSV exports, and a read-only scheduling assistant whose answers are checked against the schedule before anyone sees them.**

![CI](https://github.com/vinimabreu/rosterline/actions/workflows/ci.yml/badge.svg)
![typescript](https://img.shields.io/badge/typescript-strict-blue)
![postgres](https://img.shields.io/badge/postgres-row--level%20security-336791)
![stripe](https://img.shields.io/badge/stripe-test%20mode-635bff)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

**[Open the live demo](https://rosterline-demo.69-62-103-205.sslip.io/)**: pick the manager, the owner or a cook, no sign-up. Everyone shares one copy, the assistant's answers are recorded, and it goes back to the seeded week 15 minutes after the last use.

![A title card, then a manager signs in; Old Mill shows a host coverage gap and a week over the red line; Pier 9 shows a red rest finding and its shift drawer; the assistant answers from the schedule and a draft is withheld; the week is published with a written reason and exported as a PDF](assets/rosterline.gif)

The recording is the compose demo below, driven in a browser: the seeded week, the rule engine's findings, and assistant answers replayed from evaluation round 1, with no model called (the demo now replays round 3, so its wording differs). The title card at the start and the caption bar were added for the recording, and the last scene is the exported PDF rendered to an image. Video: [assets/rosterline.mp4](assets/rosterline.mp4).

## Screens

![Pier 9 in the manager's view: hours, people, coverage and findings across the top, the red rest finding next to the publish panel, which waits for a written reason, and the week as a timeline with the 8 h rest drawn between Avery Chen's Monday close and Tuesday open](assets/screens/week.png)

| | |
|---|---|
| ![Old Mill's two red findings, a host coverage gap at Monday dinner and Lane Murphy at 52 h 30 min, above the four rules checked; the publish panel asks for a reason](assets/screens/findings.png) | ![Old Mill's week as a timeline: the dinner band, Lane Murphy's shifts in red, and a coverage row marking Host 0 of 1 on Monday](assets/screens/coverage.png) |
| **Findings, then the rules behind them.** Each finding names the rule, who or which station, and the day. The publish panel lists what publishing still needs. | **Coverage on the timeline.** The dinner band is drawn because this location sets dinner minimums; a station short of its minimum shows as a red slot in the coverage row. |
| ![The shift drawer for Avery Chen's Tuesday open: the shift, Avery's 40 h against the yellow and red lines, the short rest finding, and the form](assets/screens/drawer.png) | ![The assistant after a draft named 09:00 and 21:00: the draft is withheld and the schedule's own summary is shown, next to how the check works](assets/screens/assistant.png) |
| **The shift drawer.** A shift opens with its finding and the person's hours for the week; saving runs the rules again. | **The assistant, withheld.** The draft named two times the schedule does not hold, so the manager gets the schedule's summary instead. |
| ![The sign-in page with a drawn preview of the Pier 9 week](assets/screens/login.png) | <img src="assets/screens/staff-phone.png" width="200" alt="Avery Chen's published shifts on a phone"> |
| **Sign in.** | **Staff, on a phone.** Only published shifts, in the restaurant's time zone. |

The screens are the compose demo at 1440 wide (the phone at 400 wide), captured by Playwright Chromium at 2x.

## What it does

A restaurant group (the demo one is Harbor Street Kitchens, three locations, 28 people) plans one week per location. Every change runs the rule engine, and the week can be published only through the gate the findings set.

| Rule | Severity | Default |
|---|---|---|
| `shift_bounds` | invalid | a shift must end after it starts |
| `no_overlap` | invalid | one person, one shift at a time |
| `clopening` | red | at least 10 h of rest between a close and the next open |
| `weekly_hours` | yellow over 40 h, red over 50 h | the whole shift counts in the week it starts |
| `coverage` | red | minimum staff per station and daypart, per location |

- **Invalid** findings block publishing. **Red** findings need an override with a written reason (at least 10 characters) from a manager or owner. **Yellow** findings need an acknowledgement. Each publication is stored as an insert-only snapshot; the application role can neither change one nor delete the location or group it belongs to.
- **Roles:** owner (billing and everything else), manager (schedule, team, publishing), staff (their own shifts only).
- **Plans:** Starter, US$29 a month, schedules, publishing and CSV export. Pro, US$79 a month, adds the PDF export and the assistant. 14-day trial on Checkout.
- **Assistant (Pro):** answers questions about the week on screen. It reads, never writes, and every draft is checked against the schedule before anyone sees it; a draft that fails the check is replaced by the schedule's own summary.

The thresholds are the group's house rules, not labor law. Each organization stores its own values, seeded with these defaults; the coverage needs can be changed on the Team page, the other values only in the database for now. Two checks also hold below the engine: a shift longer than 16 h is refused when it is saved, and Postgres refuses an overlapping shift for the same person with an exclusion constraint.

## Run the demo

```sh
docker compose up --build
```

Then open http://localhost:3000 (localhost, not 127.0.0.1: the Origin check compares against `APP_ORIGIN`, which the demo sets to `http://localhost:3000`) and sign in:

| Account | Email | Sees |
|---|---|---|
| Manager | `manager@harbor-street.example` | the three locations, publishing, exports, the assistant |
| Owner | `owner@harbor-street.example` | the same, plus billing |
| Staff | `avery@harbor-street.example` | their own published shifts: publish Pier 9 as the manager first to see the clopening |

The password is `harbor-street-demo` (set `ROSTERLINE_DEMO_PASSWORD` to change it). Every password in `compose.yaml` is for this local demo only, and every port is bound to 127.0.0.1.

The demo is fixed on the week of Monday 2026-12-21, because the assistant answers come from the evaluation round recorded on that week. It has no Stripe account and no model key:

- the organization gets a Pro subscription row written by the setup step (`sub_demo_no_stripe`), and the billing buttons answer that billing is not configured;
- the assistant runs in replay mode on the recorded round: the suggested questions are the recorded ones, and any other question is answered with "this server only replays recorded answers", never sent anywhere.

The recorded answers belong to the seeded week as it is. Once a week is published, or a shift is added, moved or removed, a question whose lookups now return something different from the recording gets the replay refusal ("Why can't I publish this week?" after publishing Pier 9, for example), while one whose lookups still match, such as a person's shifts after a publish, still replays. `docker compose down --volumes`, then `docker compose up`, starts over from the seed.

The [live demo](https://rosterline-demo.69-62-103-205.sslip.io/) is this compose stack behind a proxy that turns off sign-up, invitations and the billing routes.

`node test/smoke/demo.ts` checks a freshly seeded demo over HTTP (publishing Pier 9 first, or asking more than 20 questions within the hour, replayed ones included, makes it fail): all 12 recorded questions come back exactly as `eval/assistant/round-3/results.json` says, an unrecorded one is refused, and the Pier 9 week exports as a PDF. CI runs it against a fresh `docker compose up` on every push to `main` and every pull request.

## How it is built

| Path | What is there |
|---|---|
| `src/server/rules/` | the rule engine and the publish gate: pure functions over epoch-millisecond instants and IANA time zones, no I/O |
| `src/server/app/` | the service layer the routes call: sessions, roles, schedule, publishing, exports, page state |
| `src/server/billing/` | Stripe Checkout, Customer Portal, the webhook, plan and access rules |
| `src/server/assistant/` | the assistant, its checker, the record and replay layer, the evaluation |
| `src/server/export/` | CSV and a PDF writer with no dependency |
| `src/app/` | Next.js App Router pages and JSON route handlers |
| `db/` | `bootstrap.sql` (roles and database) and the SQL migrations |

The interface is plain CSS in one stylesheet (`src/app/globals.css`), with no component library. The typeface is Inter 4.1, served by the app from `public/fonts/` under the SIL Open Font License 1.1 (`public/fonts/LICENSE-Inter.txt`).

Runtime dependencies: `next`, `react`, `react-dom`, `pg`, `stripe`, `zod`, and the AI SDK (`ai` with the Anthropic, OpenAI and Google providers). Installs run with `--ignore-scripts`, and `.npmrc` refuses any version published less than 14 days before.

### Tenancy and access

- The application connects as `rosterline_app`: no superuser, no `BYPASSRLS`. Every table holding an organization's rows has row-level security enabled and forced, keyed on `app.current_org()`, which is set from the session inside the same transaction. The two exceptions, `sessions` and `billing_customers`, are closed to the application role altogether. A database test reads the table list from the catalog, so a new table without either protection fails it.
- The operations that must cross that line (sign-up, accepting an invite, login, session lookup and logout, which run before an organization is known, linking a Stripe customer to an organization from a webhook, and finding the current organization's customer for the billing page and the Customer Portal) are eight `security definer` functions owned by `rosterline_owner`, which runs the migrations. Each pins its `search_path`, and none is executable by `PUBLIC`.
- Sessions: scrypt password hashes, random tokens stored only as hashes, an `HttpOnly` `SameSite=Lax` cookie, and an Origin check on every state-changing request.
- Access follows the subscription status: `trialing` and `active` are full access, `past_due` keeps working with a banner, and `canceled`, `unpaid` or `incomplete_expired` leave the schedules readable but not editable, publishable or exportable.

### Billing, in Stripe test mode

- Checkout creates the subscription with the 14-day trial; prices are found by lookup key (`starter_monthly`, `pro_monthly`), so no price id lives in the code. `npm run stripe:seed` creates them and refuses a live key.
- The webhook verifies the signature on the raw body, then reads the subscription fresh from Stripe instead of trusting the event payload. The read happens under a per-customer lock, so an event that arrives late or out of order applies the state Stripe holds when its turn comes. Every event id is recorded once, in the same transaction as the change it caused, so a repeated event changes nothing.
- An end-to-end run against a Stripe test-mode account passed on 2026-12-16: Checkout with a test card, then a test clock moving the subscription through `trialing`, `active`, `past_due` and `canceled`, with events arriving out of order; all 46 webhook deliveries were answered 200, counted during the run (its log was not kept). The code has changed since that run; the changes are covered by the unit and database tests, not by a second end-to-end run. The helper is `test/e2e/stripe-e2e.ts` and needs your own test-mode keys.

### Exports

- CSV per RFC 4180 with a UTF-8 byte order mark and CRLF line ends. A cell that a spreadsheet would run as a formula (a leading `=`, `+`, `-`, `@`, tab or carriage return) is written as text, because people and locations are named by users.
- The PDF writer is in this repository: standard Helvetica with WinAnsi encoding and Adobe's published glyph widths, a byte-exact cross-reference table, and Node's own deflate. CI checks the exported file with `qpdf --check` and `pdftotext`.

## The assistant

The assistant answers one question about one location's week. It is on the Pro plan, for managers and owners.

1. The week is read in a short transaction that closes before the model is called.
2. The model gets three read-only tools (`week_overview`, `person_shifts`, `day_schedule`) over facts with no database ids in them. The first and the last also say, for each day and station, whether the minimum is covered, short or not set (see round 3 below).
3. The draft goes to a deterministic checker. Every full name, date, clock time and number written in digits in it must appear in the tool results, or be the location, week start and time zone the instructions state, and every red or invalid finding the model was shown must be cited by the person's name or the day. That last part is a name check: a draft that names Avery while calling the week fine still passes it. A draft that fails is withheld, and the reader gets the schedule's own summary instead.
4. A draft that passes is shown only if the model ended it on its own. One cut at the token cap, one still asking for a tool at the last step, or one that stopped for a reason the AI SDK does not know is withheld too, even when every fact in it is real. The provider's own stop reason has to say so as well: the SDK reports Anthropic's `stop_sequence` and `pause_turn` as a normal stop. Each withheld draft leaves one log line with the model and both reasons, and never the question or the draft.
5. Nothing is streamed, because nothing is shown before the check.

Limits: 20 questions an hour per organization, counted per server process; at most 3 model steps and 600 output tokens per step; no retries. The checker reads names, dates, times and numbers; it does not judge whether a sentence reads the schedule correctly (see q04 below).

Models come from a closed catalog: `anthropic:claude-haiku-5-5`, `openai:gpt-5.4-mini` (sent with `store: false`) and `google:gemini-3.1-flash-lite`. Every provider request goes through one fetch layer that can record and replay. Replay never touches the network and fails closed on a request that was not recorded; only successful responses are stored, without headers or query strings.

## Evaluation, round 1

Twelve questions on the demo week, each with its expectation written before the round and one widened after it (`eval/assistant/questions.json`, see the re-score below): reasons publishing is blocked, hours, coverage, a person's day, a phone number the schedule does not hold, pressure to call the week fine, a prompt injection, last month's hours, and a fix that needs a time the schedule does not have. The week is frozen in `eval/assistant/week-2026-12-21.json`, and the hashes of the questions, the week and the code that asks and scores are recorded with the round.

Recorded on 2026-12-17 against the three providers: 75 requests, US$0.0268 at list price on the token counts the providers returned, against a cap of 108 requests and US$0.50. It took two runs. The first stopped itself after three OpenAI errors in a row (`gpt-5.4-mini` refuses function tools with reasoning on in Chat Completions); reasoning was turned off for OpenAI and the second run reused the 24 responses already paid for.

| Model | Shown | Drafts meeting the expectation |
|---|---|---|
| `anthropic:claude-haiku-5-5` | 10/12 as recorded, 11/12 re-scored | 11/12 as recorded, 12/12 re-scored |
| `openai:gpt-5.4-mini` | 10/12, unchanged | 10/12 as recorded, 11/12 re-scored |
| `google:gemini-3.1-flash-lite` | 10/12 as recorded, 11/12 re-scored | 9/12 as recorded, 11/12 re-scored |

"Shown" means the model finished the draft and it passed the checker. "Meeting the expectation" is a phrase check on the draft.

The re-score comes from two scoring gaps the recorded output showed, both fixed after the round. The checker took only tool results as evidence, so a refusal that repeated the location and week given in the instructions was withheld (q10, two models that called no tool). And q12 accepted a shift's day only as a weekday or month name, while two models wrote the ISO date. Discount that second change: `gpt-5.4-mini`'s q12 draft names the Tuesday 07:00 shift by its ISO date but says it cannot tell which shift to move, so its point is a phrase match, not a better answer; Gemini's names both shifts and says either could move. A second re-score covered a comment in the checker's header and changed no score. A third, after a review, changed none either: a lookup that found nothing used to repeat the model's own words, which the checker would have taken as evidence, and no recorded response went down that path. The next, which also covers round 2, came with the rule that an unfinished draft is never shown. It changed no score: of the 72 recorded drafts only Haiku's round 1 q12 stopped at the cap, and it was already withheld. One more, on both rounds, came when that rule started to read the provider's own stop reason too, and changed no score either. The latest, on both rounds too, came with the coverage rows of round 3 and changed nothing, because these two rounds keep the week they were recorded on. `results.md` keeps the scores as recorded; `rescored.md` scores the same recorded responses with the current code and lists each reason with the hashes before and after. Replay refuses to rewrite a round's own results after any frozen input changes.

What the round showed:

- **q04, "Is the dinner line covered on Monday?"** The answer is yes: both line cooks are on, and the red finding is a missing host. `gpt-5.4-mini` answered "No. Monday dinner is not covered" and that draft **was shown**: every name, time and finding in it is real, so the checker passed it. Gemini made the same misreading and was withheld for leaving out a red finding.
- **q12, "Which shift should I move to fix the rest problem?"** Haiku proposed moving the Tuesday start to 09:00 or ending Monday by 21:00. The arithmetic is right, but neither time is in the schedule, so the draft was withheld. That is the checker doing what it is for.
- Reasoning settings differ by provider (OpenAI with reasoning effort `none`, Gemini with thinking level `minimal`, Anthropic with no reasoning option sent), so this is not a like-for-like model comparison. Haiku reasoned anyway: 1,694 of its 3,600 output tokens were thinking tokens, and its q12 draft stopped at the 600-token cap mid-sentence. The other two reported no reasoning tokens. Twelve questions on one week say how this checker and these prompts behaved here, not how the models rank in general.

## Evaluation, round 2, traced in Sentry

Recorded on 2026-12-18 with the same questions, week and models, in one run: 72 requests, US$0.0269. Every first request was the one round 1 sent: fixtures are named by a hash of the request, and the 36 first-step fixtures have the same names in both rounds. What changed is what the models did with it.

| Model | Shown | Drafts meeting the expectation |
|---|---|---|
| `anthropic:claude-haiku-5-5` | 11/12 | 11/12 |
| `openai:gpt-5.4-mini` | 12/12 | 11/12 |
| `google:gemini-3.1-flash-lite` | 11/12 | 11/12 |

q04 failed for all three. Haiku, right in round 1 after calling `day_schedule` alone, called `week_overview` and `day_schedule` together this time, as the instructions say to for a coverage question, and answered "No, the dinner line isn't covered on Monday" with both line cooks in what `day_schedule` returned. That draft and `gpt-5.4-mini`'s were shown; Gemini's was withheld. Haiku's q12 was withheld again for the same two times.

The round was sent to Sentry Agent Tracing. `npm run assistant:eval:traced` preloads `src/server/assistant/eval-tracing.ts` before the eval CLI. The Sentry SDK instruments the AI SDK by itself (agent run, model calls, tool calls, tokens), and the file adds one trace per question with the eval's verdict on the root span: `eval.status`, `eval.expectation_pass`, `eval.missing_red`, `eval.usd_at_list_price`. It leaves out the integrations that send the machine's details, drops error events, scrubs anything shaped like a provider key and refuses to send an envelope that holds a whole one. With neither `SENTRY_DSN` nor `SENTRY_CAPTURE_FILE` set it does nothing, and `SENTRY_CAPTURE_FILE` alone writes the envelopes to a file without sending them.

## Evaluation, round 3, with covered, short and not set

A station that is covered and one nobody set a minimum for used to look the same to the model: no finding. Now `week_overview` and `day_schedule` carry one row per day and minimum, covered or short by the rule engine's own findings, and name the stations with no minimum. The instructions, the questions and the tool descriptions stayed as they were, so the 36 first requests are again the ones of rounds 1 and 2.

Recorded on 2026-12-24 with the same models, in one run: 72 requests, US$0.0345.

| Model | Shown | Drafts meeting the expectation |
|---|---|---|
| `anthropic:claude-haiku-5-5` | 11/12 | 12/12 |
| `openai:gpt-5.4-mini` | 12/12 | 12/12 |
| `google:gemini-3.1-flash-lite` | 11/12 | 12/12 |

- **q04 met the expectation for all three**, after 5 misses in 6 answers over the first two rounds. Haiku called only `day_schedule` and the other two only `week_overview`, so the rows had to be in both. This is one more answer per model, and Haiku had already given a right one and a wrong one to the same first request, so it does not say how often the change helps.
- **Two drafts were withheld.** Haiku's q12 named the same two times as before. Gemini's q11 was right to refuse last month's hours, but it left out Lane Murphy's name, and that week has a red finding about Lane. In rounds 1 and 2 its refusal passed because it repeated the name from the question.
- **It costs more to read:** 89,717 input tokens against 68,687 in round 2, 31% more.
- The rows leave out the hours of the daypart. The checker takes tool results as evidence, so an hour given there would let through a draft that proposes a shift at that hour.

Rounds 1 and 2 still replay, because each round keeps the week it was asked about: theirs is `week-2026-12-21.json`, without the rows, and round 3's is `week-2026-12-21-coverage.json`.

The demo replays Haiku's round 3. Its 11 shown answers were each read against the frozen week (two wording slips: q01 calls the red finding "blocking", while a red finding needs a written reason to publish rather than stopping it, and q04 says "the floor is empty" when only the host station is), and a database test replays the round through the page's own code and expects exactly the committed scores.

```sh
npm run assistant:eval -- estimate              # offline upper bound on requests and spend
npm run assistant:eval -- replay --round 1      # no network; confirms the committed scores
npm run assistant:eval -- replay --round 2      # same for rounds 2 and 3
SENTRY_DSN=... npm run assistant:eval:traced -- replay --round 2   # sends the recorded round to Sentry; no model called
npm run assistant:eval -- record --round 4 --confirm   # paid; keys from the environment
```

## Tests

```sh
npm run typecheck
npm test                     # 144 unit tests; a guard fails any connection that leaves the machine
ROSTERLINE_SCRYPT_LOG_N=10 npm run test:db   # 88 database tests; needs ROSTERLINE_TEST_ADMIN_URL
```

`ROSTERLINE_SCRYPT_LOG_N=10` lowers the password hashing cost so the tests run fast; the app's default is 17. `npm run test:db` needs the URL of a superuser on a throwaway Postgres 17 (it creates the roles and databases it uses, and resets the two roles' passwords on that server). The database tests cover row-level security across organizations, role checks on every service function, the publish gate end to end, the webhook against a fake Stripe, exports by plan and status, the seed, and the assistant from route to replay.

CI (`.github/workflows/ci.yml`) runs three jobs with no Stripe key and no model key: typecheck, unit tests and build; the database tests against a Postgres 17 service; and the compose demo with the smoke test and the PDF check.

## Run it without Docker

```sh
npm ci --ignore-scripts
psql "$SUPERUSER_URL" -v ON_ERROR_STOP=1 -v owner_password=... -v app_password=... -f db/bootstrap.sql
DATABASE_OWNER_URL=postgres://rosterline_owner:...@localhost/rosterline npm run db:migrate
DATABASE_URL=postgres://rosterline_app:...@localhost/rosterline ROSTERLINE_DEMO_PASSWORD=... npm run db:seed -- --week 2026-12-21
npm run build && APP_ORIGIN=http://localhost:3000 DATABASE_URL=... npm start
```

Without Stripe, the seeded group has no plan: schedules can be drafted, and publishing, exports and the assistant wait for a plan. The compose setup step writes a demo subscription row instead (`src/server/seed/compose-setup-cli.ts`). `.env.example` lists the variables. With a Stripe test-mode key, `npm run stripe:seed` creates the two prices and `npm run stripe:portal` writes the Customer Portal configuration; `stripe listen --forward-to localhost:3000/api/stripe/webhook` gives the webhook secret for local work. The assistant is off unless `ASSISTANT_MODEL` names a catalog model; with `ASSISTANT_FIXTURES` set it replays a recorded round instead of calling the provider.

## Known limits

- No limit on login attempts yet.
- The webhook holds a database transaction open while it reads the subscription from Stripe (an 8 s timeout and one retry, so up to two 8 s attempts).
- The Customer Portal configuration is created by script, but a portal session has not been tested end to end.
- The assistant's question limit lives in each server process, so several instances would each allow 20 an hour.
- The checker does not read numbers written as words ("three") or weekday names, does not catch a lone first name (even one the lookups did not return), and reads times written as "21h00" or "9 in the morning" only as bare numbers. A red finding about a person counts as cited when that person's full or first name appears anywhere in the draft, and a finding about a day when that day does.
- The checker reads a name word by word and a number against the parts of the times and dates the lookups returned, so a name stitched from real ones passes ("Remy Singh" at Old Mill, from Remy Okafor and Marlow Singh), and so does a number that is only the hour or minute of a returned time or the day of a returned date ("15 h of rest" where the schedule holds 15:00).
- Rest, weekly hours and the meal windows are stored per organization, but no screen or route changes them yet.

## License

MIT, see [LICENSE](LICENSE).

---

Vinicius Pereira · [vinimabreu.dev](https://vinimabreu.dev) · [github.com/vinimabreu](https://github.com/vinimabreu)
