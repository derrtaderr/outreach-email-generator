// The approve-once loop through the real CLI: run, approve-system, run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { main } from '../src/cli.mjs';
import { signRaw } from '../src/stages/ingest.mjs';
import { verifyChain, parseLedger } from '../src/ledger.mjs';
import { fixtureBatch } from '../src/test-batch.mjs';
import { loadFixtures } from '../src/runner.mjs';
import { defaultConfig } from '../src/config.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'signal-desk.mjs');
const workspace = () => mkdtempSync(join(tmpdir(), 'signal-desk-system-'));

function cli(dir, args, env = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, ...args], {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...env },
  });
  return { status, stdout, stderr };
}
const storePath = (dir) => join(dir, 'runs', 'system-approvals.jsonl');
const store = (dir) => parseLedger(readFileSync(storePath(dir), 'utf8'));

test('run, approve-system, run: nothing goes out until the one approval, then everything checked does', () => {
  const dir = workspace();
  const first = cli(dir, ['run']);
  assert.equal(first.status, 0);
  assert.match(first.stdout, /0 passed to handoff/);
  assert.match(first.stdout, /SYSTEM_NOT_APPROVED/);
  assert.match(first.stdout, /approve-system/, 'and it says what to type next');

  assert.equal(cli(dir, ['approve-system', '--by', 'dana.reviewer']).status, 0);
  const second = cli(dir, ['run']);
  assert.match(second.stdout, /2 passed to handoff/);
  assert.match(second.stdout, /0 awaiting a human/);

  const runId = second.stdout.match(/run-[0-9a-f]{12}/)[0];
  assert.match(cli(dir, ['replay', runId]).stdout, /is an exact match/, 'and that run replays');
  const lead = second.stdout.match(/(lead-[0-9a-f]{12})\s+handoff/)[1];
  assert.match(cli(dir, ['explain', lead]).stdout, /SYSTEM_APPROVED[\s\S]*dana\.reviewer/);
});

test('approve-system with no name shows the test batch and the drafts, and records nothing', () => {
  const dir = workspace();
  const { status, stdout } = cli(dir, ['approve-system']);
  assert.equal(status, 0);
  assert.match(stdout, /system-[0-9a-f]{16}/);
  assert.match(stdout, /14 of 14/);
  assert.match(stdout, /PII_IN_BODY/);
  assert.match(stdout, /Hi Dana,/, 'the person sees what the system writes');
  assert.match(stdout, /Nothing recorded/);
  assert.equal(existsSync(storePath(dir)), false);
});

test('the record holds who, when, the hash and every result, in a hash chain', () => {
  const dir = workspace();
  const { stdout } = cli(dir, ['approve-system', '--by', 'dana.reviewer', '--note', 'read all three']);
  const entries = store(dir);
  assert.equal(entries.length, 1);
  assert.deepEqual(verifyChain(entries), { ok: true });
  const [entry] = entries;
  assert.equal(entry.actor, 'human');
  assert.equal(entry.by, 'dana.reviewer');
  assert.equal(entry.note, 'read all three');
  assert.ok(!Number.isNaN(Date.parse(entry.at)));
  assert.equal(entry.system_version, stdout.match(/system-[0-9a-f]{16}/)[0]);
  assert.equal(entry.batch.total, 14);
  assert.equal(entry.batch.results.length, 14);
  for (const result of entry.batch.results) assert.equal(result.ok, true);
});

test('approving the same version twice records nothing the second time and names the first approver', () => {
  const dir = workspace();
  cli(dir, ['approve-system', '--by', 'dana.reviewer']);
  const again = cli(dir, ['approve-system', '--by', 'someone.else']);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already approved[\s\S]*dana\.reviewer/);
  assert.equal(store(dir).length, 1);
});

test('an edited store is refused, so an approval cannot be moved to another version', () => {
  const dir = workspace();
  cli(dir, ['approve-system', '--by', 'dana.reviewer']);
  const entry = store(dir)[0];
  writeFileSync(storePath(dir), `${JSON.stringify({ ...entry, system_version: 'system-ffffffffffffffff' })}\n`);
  assert.notEqual(cli(dir, ['run']).status, 0);
  const again = cli(dir, ['approve-system', '--by', 'x']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /broken hash chain/);
});

test('an empty name, a stray word and an unknown mode are refused', () => {
  const dir = workspace();
  assert.equal(cli(dir, ['approve-system', '--by', ' ']).status, 2);
  assert.equal(cli(dir, ['approve-system', 'yes']).status, 2);
  for (const args of [['run'], ['approve-system', '--by', 'x']]) {
    const { status, stderr } = cli(dir, args, { SIGNAL_DESK_APPROVAL: 'none' });
    assert.equal(status, 2);
    assert.match(stderr, /APPROVAL_MODE_INVALID/);
  }
  assert.equal(existsSync(join(dir, 'runs')), false);
});

test('the wrong approve for the mode is refused and says which one to use', () => {
  const dir = workspace();
  cli(dir, ['run'], { SIGNAL_DESK_APPROVAL: 'per-draft' });
  const one = cli(dir, ['approve', 'lead-']);
  assert.equal(one.status, 2);
  assert.match(one.stderr, /approve-system/);
  assert.equal(existsSync(join(dir, 'runs', 'approvals.jsonl')), false);
  const two = cli(dir, ['approve-system', '--by', 'x'], { SIGNAL_DESK_APPROVAL: 'per-draft' });
  assert.equal(two.status, 2);
  assert.match(two.stderr, /per-draft/);
});

// --- the batch can fail -----------------------------------------------------------------------

test('the fixture batch fails when a rule stops catching a hostile fixture', async () => {
  const fixtures = loadFixtures();
  assert.equal((await fixtureBatch({ fixtures })).ok, true);
  const { pipeline } = await import('../src/config.mjs');
  const blind = pipeline.map((stage) => (stage.name === 'gate' ? { name: 'gate', run: (lead) => ({ status: 'PASS', output: lead, entries: [], reason_codes: [] }) } : stage));
  const batch = await fixtureBatch({ fixtures, stages: blind });
  assert.equal(batch.ok, false);
  assert.ok(batch.results.some((r) => !r.ok && r.expected === 'PII_IN_BODY' && r.outcome === 'PASS'));
});

test('the fixture batch fails when a good fixture is refused, or a fixture has no expected outcome', async () => {
  const strict = { ...defaultConfig, gate: { ...defaultConfig.gate, minBodyChars: 5000 } };
  assert.equal((await fixtureBatch({ config: strict })).ok, false);
  const fixtures = loadFixtures();
  assert.equal((await fixtureBatch({ fixtures: { ...fixtures, expected: fixtures.expected.slice(1) } })).ok, false);
});

test('a batch that wrote no draft at all proves nothing and fails', async () => {
  const fixtures = loadFixtures();
  const keep = fixtures.expected.findIndex((e) => e === 'MALFORMED_PAYLOAD');
  const batch = await fixtureBatch({ fixtures: { ...fixtures, signals: [fixtures.signals[keep]], expected: [fixtures.expected[keep]] } });
  assert.equal(batch.ok, false);
});

// --- live: the user's own leads are the batch --------------------------------------------------

const SECRET = 'live-signal-secret-for-tests';
const SOURCE = 'https://directory.example.com/company/acme.example.com';
const DRAFT = {
  subject: 'A question about Acme Robotics',
  body: 'Hi Dana,\n\nAt around 240 people, who decides which inbound signals are worth a human reply?\n\nWorth a short conversation?',
  claim_refs: [{ field: 'employee_count', citation: SOURCE }],
};
const VERDICT = { verdict: 'PASS', criteria: ['claim_grounding', 'audience_fit', 'tone'].map((name) => ({ name, verdict: 'PASS', note: 'ok' })) };

function liveWorld({ draft = DRAFT, ids = ['1'] } = {}) {
  const dir = workspace();
  const signals = join(dir, 'signals');
  mkdirSync(signals);
  for (const id of ids) {
    const bytes = JSON.stringify({
      id: `sig-${id}`, source: 'own', received_at: new Date().toISOString(),
      payload: {
        company: { name: 'Acme Robotics', domain: 'acme.example.com' },
        contact: { name: 'Dana Ruiz', email: `dana${id}@acme.example.com`, title: 'VP Revenue Operations' },
        intent: { page: '/pricing', visits: 4 }, sources: [SOURCE],
      },
    });
    writeFileSync(join(signals, `${id}.json`), bytes);
    writeFileSync(join(signals, `${id}.json.sig`), signRaw(SECRET, bytes));
  }
  let calls = 0;
  const httpTransport = async (url, options) => {
    calls += 1;
    const body = options.method === 'POST'
      ? { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(options.body.includes('release gate') ? VERDICT : draft) }] }
      : { as_of: new Date(Date.now() - 86400000).toISOString(), claims: { employee_count: 240, industry: 'industrial robotics' } };
    return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  const go = async (argv, env = {}) => {
    const out = []; const err = [];
    const status = await main({
      argv, cwd: dir, httpTransport, out: (l) => out.push(l), err: (l) => err.push(l),
      env: { SIGNAL_DESK_ANTHROPIC_KEY: 'k-test', SIGNAL_DESK_SIGNAL_SECRET: SECRET, ...env },
    });
    return { status, stdout: out.join('\n'), stderr: err.join('\n') };
  };
  return { dir, go, calls: () => calls, latest: () => readFileSync(join(dir, 'runs', 'latest'), 'utf8').trim() };
}

test('live: an unapproved run is the test batch, approving it calls nothing, and the next run hands off', async () => {
  const w = liveWorld();
  const first = await w.go(['run', '--live']);
  assert.match(first.stdout, /SYSTEM_NOT_APPROVED/);
  assert.match(first.stdout, new RegExp(`approve-system --run ${w.latest()}`));

  const billed = w.calls();
  const shown = await w.go(['approve-system', '--run', w.latest()]);
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /At around 240 people/, 'the drafts are shown before anybody approves');
  assert.equal(existsSync(storePath(w.dir)), false);

  assert.equal((await w.go(['approve-system', '--run', w.latest(), '--by', 'dana'], { SIGNAL_DESK_ANTHROPIC_KEY: '', SIGNAL_DESK_SIGNAL_SECRET: '' })).status, 0);
  assert.equal(w.calls(), billed, 'approving fetched nothing and called no model');
  assert.equal(store(w.dir)[0].mode, 'live');

  assert.match((await w.go(['run', '--live'])).stdout, /1 passed to handoff/);
  assert.equal((await w.go(['replay', w.latest()])).status, 0, 'the live run replays, approval included');
});

test('live: another model is another system, and it stops until it is approved', async () => {
  const w = liveWorld();
  await w.go(['run', '--live']);
  await w.go(['approve-system', '--run', w.latest(), '--by', 'dana']);
  const changed = await w.go(['run', '--live'], { SIGNAL_DESK_MODEL: 'another-model' });
  assert.match(changed.stdout, /SYSTEM_VERSION_CHANGED/);
  assert.match(changed.stdout, /0 passed to handoff/);
  const stale = await w.go(['approve-system', '--run', w.latest(), '--by', 'dana']);
  assert.notEqual(stale.status, 0, 'that run was made with a model this command is not set to');
  assert.match(stale.stderr, /SYSTEM_VERSION_CHANGED/);
  assert.equal(store(w.dir).length, 1);
});

test('live: the fixture approval does not approve the live system', async () => {
  const w = liveWorld();
  await w.go(['approve-system', '--by', 'dana']);
  assert.match((await w.go(['run', '--live'])).stdout, /SYSTEM_NOT_APPROVED/);
});

test('live: a batch with one refused lead cannot be approved', async () => {
  const w = liveWorld({ draft: { ...DRAFT, body: `${DRAFT.body}\n\nCongratulations on the Series C.` } });
  await w.go(['run', '--live']);
  const { status, stderr, stdout } = await w.go(['approve-system', '--run', w.latest(), '--by', 'dana']);
  assert.equal(status, 1);
  assert.match(stderr, /SYSTEM_TEST_FAILED/);
  assert.match(stdout, /UNGROUNDED_PROSE_CLAIM/);
  assert.equal(existsSync(storePath(w.dir)), false);
});

test('live: an edited draft, a missing draft, an edited ledger and a fixture run cannot be a batch', async () => {
  const w = liveWorld();
  await w.go(['run', '--live']);
  const id = w.latest();
  const held = join(w.dir, 'runs', id, 'held');
  const file = join(held, readdirSync(held)[0]);
  const original = readFileSync(file, 'utf8');
  const attempt = () => w.go(['approve-system', '--run', id, '--by', 'dana']);

  writeFileSync(file, original.replace('240 people', '900 people'));
  assert.equal((await attempt()).status, 1);
  rmSync(file);
  assert.equal((await attempt()).status, 1);
  writeFileSync(file, original);

  const ledger = join(w.dir, 'runs', id, 'ledger.jsonl');
  const lines = readFileSync(ledger, 'utf8');
  writeFileSync(ledger, lines.trimEnd().split('\n').slice(0, -1).join('\n') + '\n');
  assert.equal((await attempt()).status, 1);
  writeFileSync(ledger, lines);

  await w.go(['run']);
  assert.equal((await w.go(['approve-system', '--run', w.latest(), '--by', 'dana'])).status, 2);
  assert.equal((await w.go(['approve-system', '--run', '../../etc', '--by', 'dana'])).status, 2);
  assert.equal(existsSync(storePath(w.dir)), false);
  assert.equal((await attempt()).status, 0, 'and the untouched batch is approvable');
});

test('live: --plan says whether this system is approved before anything is billed', async () => {
  const w = liveWorld();
  assert.match((await w.go(['run', '--live', '--plan'])).stdout, /not approved/);
  assert.equal(w.calls(), 0);
});
