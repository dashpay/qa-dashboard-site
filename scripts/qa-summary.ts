// Write `qa-summary.json` for the contract the site is deployed with.
//
//   npm run qa-summary -- <out-file>                  read the contract
//   npm run qa-summary -- <out-file> <published-url>  keep the published file
//
// The second form is for a deploy that could not read the contract: a Pages
// deploy replaces the whole site, so the file already published has to go back
// into it. It keeps its `generated_at`, which tells readers how old it is.

import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { envDefaults, parseRuntimeConfig, type AppConfig } from '../src/config';
import { assertQaSummary, generateQaSummary, type QaSummary } from '../src/data/qaSummary';
import { createSource } from '../src/data/source';

const PLATFORM = 'https://github.com/dashpay/platform.git';
const REQUEST_TIMEOUT_MS = 30_000;

/** A request that gives up, so a silent server cannot hold the deploy. */
const get: typeof fetch = (input, init) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

const listTags = async () => {
  const { stdout } = await promisify(execFile)(
    'git',
    ['ls-remote', '--tags', PLATFORM, 'v*'],
    { timeout: REQUEST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
  );
  return stdout;
};

/** `public/config.json` over the build's environment, as on the page. */
async function siteConfig(): Promise<AppConfig> {
  let runtime: Partial<AppConfig> = {};
  try {
    const file = await readFile(new URL('../public/config.json', import.meta.url), 'utf8');
    runtime = parseRuntimeConfig(JSON.parse(file));
  } catch {
    // A missing or invalid file sets nothing.
  }
  return { ...envDefaults(), ...runtime };
}

async function publishedSummary(url: string, config: AppConfig): Promise<QaSummary> {
  // The query keeps a cached copy from standing in for the latest deploy.
  const res = await get(`${url}?at=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const summary: unknown = await res.json();
  assertQaSummary(summary);
  if (summary.contract_id !== config.contractId || summary.network !== config.network) {
    throw new Error('The published summary is of another contract');
  }
  return summary;
}

async function main() {
  const [out, published] = process.argv.slice(2);
  if (!out) throw new Error('Usage: qa-summary <out-file> [published-url]');
  const config = await siteConfig();
  const summary = published
    ? await publishedSummary(published, config)
    : await generateQaSummary(config, {
        source: createSource(config),
        fetch: get,
        listTags,
        now: Date.now,
      });
  await writeFile(out, `${JSON.stringify(summary)}\n`);
  const { recorded, cases, pass } = summary.family_latest.totals;
  console.log(
    `${out}: ${summary.release} ${recorded}/${cases} recorded, ${pass} pass (${summary.generated_at})`,
  );
}

// The SDK keeps connections open, so the process has to be ended.
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
