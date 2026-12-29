// Runs `npm run qa-summary` in a copy of the project, to check which contract it
// resolves. Keeping a published file reads nothing but that file, and succeeds
// only when it is of the configured contract.

import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILE_CONTRACT = 'F'.repeat(44);
const PRODUCTION_CONTRACT = 'P'.repeat(44);
const DEVELOPMENT_CONTRACT = 'D'.repeat(44);

const counts = { cases: 0, recorded: 0, pass: 0, fail: 0, blocked: 0, skipped: 0 };
const summaryOf = (contractId: string) => ({
  schema_version: 1,
  generated_at: '2026-12-29T13:45:00Z',
  network: 'testnet',
  contract_id: contractId,
  release: '5.2',
  newest_prerelease: null,
  family_latest: { totals: counts, by_app: {} },
  newest_prerelease_only: { totals: counts, by_app: {} },
});

/** The environment without what Vite, or this test run, puts into it. */
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(VITE|VITEST)(_|$)|^(NODE_ENV|MODE|DEV|PROD|SSR|BASE_URL)$/.test(key),
    ),
  );

let server: Server;
let origin: string;
let project: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const contractId = new URL(req.url!, 'http://localhost').pathname.slice(1);
    res.end(JSON.stringify(summaryOf(contractId)));
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => server.close());

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'qa-summary-'));
  for (const path of ['src', 'scripts', 'package.json', 'vite.config.ts']) {
    await cp(join(ROOT, path), join(project, path), { recursive: true });
  }
  await symlink(join(ROOT, 'node_modules'), join(project, 'node_modules'));
  await writeFile(join(project, '.env.production'), `VITE_CONTRACT_ID=${PRODUCTION_CONTRACT}\n`);
  await writeFile(join(project, '.env.development'), `VITE_CONTRACT_ID=${DEVELOPMENT_CONTRACT}\n`);
});

afterEach(() => rm(project, { recursive: true, force: true }));

async function configFile(text: string) {
  await mkdir(join(project, 'public'));
  await writeFile(join(project, 'public/config.json'), text);
}

/** Resolves when the command takes `contractId` for the configured contract. */
async function keep(contractId: string) {
  const out = join(project, 'out.json');
  await promisify(execFile)(
    'npm',
    ['run', '--silent', 'qa-summary', '--', out, `${origin}/${contractId}`],
    { cwd: project, env: cleanEnv() },
  );
  expect(JSON.parse(await readFile(out, 'utf8'))).toEqual(summaryOf(contractId));
}

describe('npm run qa-summary', { timeout: 30_000 }, () => {
  it('should put public/config.json above the environment', async () => {
    await configFile(JSON.stringify({ contractId: FILE_CONTRACT }));
    await keep(FILE_CONTRACT);
  });

  it('should take what config.json leaves out from the production build environment', async () => {
    await configFile(JSON.stringify({ network: 'testnet' }));
    await keep(PRODUCTION_CONTRACT);
  });

  it('should work from the environment alone when there is no config.json', async () => {
    await keep(PRODUCTION_CONTRACT);
  });

  it('should pass over a config.json that is not valid JSON, as the page does', async () => {
    await configFile('{');
    await keep(PRODUCTION_CONTRACT);
  });
});
