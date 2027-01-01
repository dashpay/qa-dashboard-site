# Dash Platform QA Dashboard

A **read-only** status dashboard for the on-chain QA framework on Dash Platform.
It reads the `dash-qa` data contract (document types `testCase`, `testRun` and,
when the contract has it, `testSession`), computes the latest result per test
client-side, and renders who is testing right now, a tier × category status
matrix, per-test run history, summary counts, and filters.

The **Timeline** screen shows every result recorded over the last 6 months,
30 days, 7 days, 3 days or 1 day: one row per app, a bar per step of time
stacked by result, and the test sessions above the bars. A click on a bar or on
a session lists what it holds, and each result opens its test. A pass is light
green (**Pass again**) when the test was already green: its previous result on
the same release family was a pass too.

A test's description is one line of Markdown from its test plan. The test's
panel shows it as labelled sections and numbered steps, links pull request
numbers to GitHub, and opens another test of the same app from its id.

- **Read-only (v1):** no wallet, no signing, no writes. Queries are
  proof-verified via the [Evo SDK](https://www.npmjs.com/package/@dashevo/evo-sdk)
  (`trusted` mode pre-fetches quorum keys and verifies Platform proofs).
- **Stack:** Vite + React + TypeScript.
- **Data source:** the `dash-qa` contract produced by the sibling
  "on-chain QA data contract + seed from TEST_PLAN" task. The contract ID and
  network are fully configurable (see [Configuration](#configuration)).

> Submitting runs from the browser (which needs wallet signing) is intentionally
> **out of scope for v1**. The seam is stubbed under
> [`src/features/submit-run/`](src/features/submit-run/README.md) so it can be
> added later without touching the read path.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Open the app and either:

- click **Load demo data** (or visit `?demo=1`) to explore with a bundled sample
  dataset — no network needed; or
- open **⚙ Data source**, paste the `dash-qa` **contract id**, pick the
  **network**, and click **Apply & load**.

## Configuration

The dashboard needs a **contract id** and a **network**. There is no single
hard-coded value — resolution runs through these layers, highest precedence
first:

| Precedence | Source | Use case |
|---|---|---|
| 1 | **URL query** — `?contract=<id>&network=testnet`, or `?demo=1` | Shareable deep links (e.g. from TEST_PLAN / a QA issue). |
| 2 | **In-app settings** (⚙ Data source) → `localStorage` | A person trying it locally. |
| 3 | **`public/config.json`** (fetched at runtime) | A fixed deploy you can re-point without rebuilding. |
| 4 | **Build-time env** — `VITE_CONTRACT_ID`, `VITE_NETWORK` | Baking the contract into the bundle / CI. |
| 5 | Defaults (`network: testnet`, contract empty) | — |

### Where to get the contract id

The sibling contract task writes `contract-id.<network>.json` (e.g.
`contract-id.testnet.json`) when it registers the contract:

```json
{ "network": "testnet", "contractId": "<base58 contract id>", "...": "..." }
```

Copy that `contractId` into whichever layer fits:

- **Local:** paste it into ⚙ Data source, or copy `.env.example` → `.env` and set
  `VITE_CONTRACT_ID`.
- **Fixed deploy without rebuild:** copy `public/config.example.json` →
  `public/config.json` and set `contractId` (this file is gitignored by default;
  commit it if you want it version-controlled).
- **CI / GitHub Pages:** set the `CONTRACT_ID` (and optional `NETWORK`)
  repository **variables** — the deploy workflow passes them as `VITE_*`.

> Testnet resets periodically, so the contract id changes when it is
> re-registered. Re-point the dashboard via any layer above; no code change
> needed.

### Deep links

- `?demo=1` — load the bundled demo dataset.
- `?view=timeline&range=7d` — open the timeline on a period (`6mo`, `30d`, `7d`,
  `3d` or `1d`).
- `?contract=<base58>&network=testnet` — point at a specific contract.
- `?contract=<base58>&network=devnet&devnet=<name>`: the same on a devnet.
- `?test=CORE-05&app=SwiftExampleApp` — open that test's run-history drawer on
  load. Test ids repeat across apps; without `&app=` the app last viewed is used.

## Expected contract schema

The dashboard reads these `dash-qa` document types (field names mirror the
sibling task's `schema/qa-contract.documents.json`). The normaliser
([`src/sdk/normalize.ts`](src/sdk/normalize.ts)) is tolerant of synonyms and of
the TEST_PLAN emoji vocabulary, so minor drift degrades gracefully.

The contract is **normalised** (v3+): `tier`, `category`, and `app` are separate
lookup document types (`{ code, name }`), and `testCase` / `testRun` reference
them by integer `code`. The dashboard fetches those lookups up front and
resolves the codes back to names (so the matrix/filters show `Essential` /
`Core`, not `0` / `0`); unresolved or string-typed values pass through, so older
contracts still work.

**Lookups** — `tier` / `category` / `app`, each `{ code (int), name }`
(`app` also carries `platform`, `description`).

**`testCase`** — one row of the TEST_PLAN §4 catalog:
`testId` (e.g. `CORE-05`), `app`/`tier`/`category` (integer FK codes → resolved
names), `title`, `layer`, `implStatus` (the glyph ✅/🧪/⚠️/🔌/🚫),
`description`, `entryPoint`, `prerequisites`, `planCommit`.

**`testRun`** — an append-only execution record:
`testId`, `app` (FK code → name), `result` (enum `pass`/`fail`/`blocked`/`skipped`),
`network` (integer id — `0`=mainnet, `1`=testnet, `2`=devnet, `3`=regtest —
mapped to a name), `buildRef`, `device`, `evidence` (txid / URL / path —
classified for display), `notes`, `blockerReason`. `$createdAt` is the run time.
Test ids repeat across apps, so a test is the pair `(app, testId)`: the App
selector in the header scopes the whole dashboard to one app.

A run is recorded by any identity the contract owner listed in the `admin`
document type, so runs have several owners. The dashboard reads them whoever
recorded them and shows the recorder on each run.

### How "latest result" is computed

Platform has no `GROUP BY`, so the reduction is client-side: fetch all
`testRun` docs (paginated), sort by `$createdAt` desc (ties by larger `$id`),
then take the first run per `testId` within the selected app. The contract
indexes `$createdAt` only as the last property of composite indices (e.g.
`[app,testId,$createdAt]`), so a global "order all runs by time" query isn't
possible — paging through every run and sorting in the client is both index-safe
and complete for an append-only audit log of this size. No scan has a cap: a
limit in primary-key order would drop arbitrary runs, not the oldest ones.

### Active runs

A `testSession` document is a short-lived claim: "this agent is testing these
tests of this app on this build". The dashboard shows:

- an **Active runs** panel across all apps, with each session's scope, progress
  and lease (**Expired** once it ran out without a renewal, **Lease unknown**
  when its times are missing, which still counts as held);
- **In progress by X** on a session's current test and **Claimed by X** on the
  rest of its scope that has no run in that session yet;
- the live claim, and the agent behind each session run, in the run history.

Leases are judged by block time, taken from the proof of the same read, and an
answer from an older block than the one shown is refused. Progress is shown only
once the recorder's runs are read up to that block. The panel warns when the
block is over ten minutes old. A contract without the `testSession` type shows
no session UI. The rules live in
[`src/data/sessions.ts`](src/data/sessions.ts).

### Staying current

While the page is visible it polls every 30 s: sessions, then each known
recorder's runs since that recorder's own watermark.

From Platform 5.2 (protocol version 16) nodes also stream committed changes. The
dashboard follows the contract's `testRun`, `testSession` and `admin` documents,
and a change makes it poll at once, at most every 10 s. The stream only says when
to read: everything shown still comes from a proved read, which is repeated when
the node that answers is behind the change. While the stream is live the timer
slows to 2 minutes. It stays on because a node can leave a change out without a
trace, and because a lease runs out without any change. Whenever the stream
cannot be relied on, polling is back at 30 s. The line above the results shows
which of the two is running, and why.

The SDK mends a broken stream itself. When it gives up, the dashboard opens a new
one from the block after the last one delivered, or from the current block when
that one cannot be read any more, and polls once it is live to close the gap.

Failures of a poll back off to 60, 120 and 300 s and keep the data already shown.
Once an hour, and on **Refresh**, it scans all runs and the test catalog again.
Runs are only ever added, never removed. **Auto-refresh** can be switched off; the choice is remembered.
Hiding the page or switching it off ends the stream, and cancels an automatic
poll that is still reading or waiting for its turn; a manual refresh carries on.

All reads share a budget of 100 requests a minute, under the gateway's limit of
150; a larger scan takes longer rather than being cut short. A document or
contract read that gets no answer within 10 s is asked again, up to three times,
so one stuck request cannot stall a load or stop the polling. Connecting to the
network has no such deadline.

### Which release a pass counts for

A pass is green only on the **current release family**: the one of platform's
default branch. A pass on any other family is purple and names it, such as
`Pass (5.1)`. A test's latest result is its newest run on the current family;
only without one does the newest run on another family show.

A run stores just its `buildRef`, so the family is read from the platform
repository at that commit ([`src/data/release.ts`](src/data/release.ts)). The
protocol version decides, because a development branch keeps the previous
release's package version until its first prerelease. **When a release family
gets a new protocol version, add it to `FAMILY_OF_PROTOCOL` there.** Builds that
are no commit fall back to the version they start with (`v5.2.0-dev.1`); one
that tells nothing shows as `release unknown`.

## qa-summary.json

The site publishes its headline counts as a static file, for tools that do not
run the Evo SDK:
<https://dashpay.github.io/qa-dashboard-site/qa-summary.json>

| Field | Meaning |
|---|---|
| `schema_version` | `1`. |
| `generated_at` | When the reads started, UTC. |
| `network`, `contract_id` | The contract read, from `public/config.json`. |
| `release` | The current release family, such as `5.2`. |
| `newest_prerelease` | `{ tag, commit }` of the family's newest `dev`, `alpha`, `beta` or `rc` tag in dashpay/platform, or `null`. |
| `family_latest` | Each test's newest run on the release family. |
| `newest_prerelease_only` | Each test's newest run on that prerelease's commit or tag. |

Each of the last two holds `totals` and `by_app`, keyed by the app's integer
code. A count is `{ cases, recorded, pass, fail, blocked, skipped }`, where
`recorded` is the sum of the four results. `cases` counts the tests in the
catalog, whether they have a run or not. No text read from the chain is
included.

The results follow the rules of the page: the same code reduces the runs
([`compute.ts`](src/data/compute.ts)) and tells the release of a build
([`release.ts`](src/data/release.ts)). So `family_latest` passes are the page's
green passes. The tag of a new prerelease appears before anybody has tested it.
Until then, and when `newest_prerelease` is `null`, every count in
`newest_prerelease_only` but `cases` is zero.

**Check `generated_at` before using the file.** It is refreshed hourly, but
GitHub can delay or skip scheduled runs, and turns schedules off in a repository
without activity for 60 days.

When testnet or GitHub cannot be read:

- A scheduled or manual run fails, and the previous file stays published.
- A push still deploys the site, with a warning. It keeps the previous file only
  if that can be fetched from the live site and is a valid summary of the same
  contract. Otherwise it deploys without the file, which is missing until a
  later run succeeds.

To write it locally: `npm run qa-summary -- qa-summary.json`. To refresh the
published one now, run the **Build & Deploy** workflow from `main`.

## Scripts

```bash
npm run dev        # dev server (serves from / locally)
npm run build      # typecheck + production build to dist/
npm run preview    # serve the production build locally
npm test           # unit tests (vitest) — normalise, aggregation, sessions, refresh
npm run typecheck  # tsc, no emit
npm run qa-summary -- <file>   # write qa-summary.json from the live contract
```

## Deployment (GitHub Pages)

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs on push to
`main`, hourly and on demand: it typechecks, tests, builds, writes
[`qa-summary.json`](#qa-summaryjson), and publishes `dist/` to GitHub Pages.

The production build uses base path `/qa-dashboard-site/` (the repo name) to
match `https://<org>.github.io/qa-dashboard-site/`. For a custom domain or
Vercel, set `VITE_BASE=/` at build time.

One-time setup: in the repo settings, enable **Pages → Build and deployment →
Source: GitHub Actions**. Optionally set the `CONTRACT_ID` repository variable
to bake the live contract into the deployed bundle.

## Project structure

```
src/
  config.ts              # contract id + network resolution (URL/LS/json/env)
  prose.ts               # a test's description as sections, steps, links (pure)
  sdk/
    client.ts            # Evo SDK connection (trusted, memoised per network)
    documents.ts         # fetch cases / runs / sessions / admins (+ demo short-circuit)
    scan.ts              # paging rules for complete reads
    events.ts            # the contract's committed changes, as a stream
    deadline.ts          # deadline, reissue and cancellation of a read
    pacer.ts             # the shared request budget
    normalize.ts         # raw Platform docs → typed model (tolerant)
    types.ts             # domain model + enums + ordering
  data/
    compute.ts           # latest-per-test, matrix, summary, filters (pure)
    qaSummary.ts         # the published qa-summary.json
    sessions.ts          # scope, lease, progress and claims (pure)
    qaStore.ts           # loaded data and how it is kept current
    poller.ts            # visibility-aware polling with backoff
    stream.ts            # one event stream kept open, and whether it is live
    refresher.ts         # the stream tells the poller when to read
    useQaData.ts         # React hook over the store and refresher
    demo.ts              # bundled demo dataset (?demo=1)
  components/            # SummaryCounts, StatusMatrix, Filters, TestList, RunHistory, …
  features/submit-run/   # future write feature — stub only, never imported by reads
```

## License

MIT
