// The system version: one hash over everything that decides what a draft says or whether it passes.
//
// The property under test is one-directional and it matters which direction. Leaving something OUT of
// the hash means a change nobody approved goes through, so the hash covers everything by default and
// each exclusion is named and tested.

import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemVersion, ruleFiles, isOutsideTheVersion } from '../src/system-version.mjs';
import { defaultConfig, pipeline } from '../src/config.mjs';
import { liveConfig } from '../src/live/config.mjs';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const version = (config = defaultConfig, extra = {}) => systemVersion({ config, stages: pipeline, ...extra });

function srcCopy() {
  const dir = join(mkdtempSync(join(tmpdir(), 'signal-desk-src-')), 'src');
  cpSync(SRC, dir, { recursive: true });
  return dir;
}

function edited(dir, file, from, to) {
  const path = join(dir, file);
  const before = readFileSync(path, 'utf8');
  assert.ok(before.includes(from), `${file} contains the text this test edits`);
  writeFileSync(path, before.replace(from, to));
}

test('the version is stable, and names itself', () => {
  assert.match(version(), /^system-[0-9a-f]{16}$/);
  assert.equal(version(), version());
});

test('a config change moves the version: template, rule, threshold, source', () => {
  const changes = [
    { ...defaultConfig, draft: { ...defaultConfig.draft, maxBodyChars: 901 } },
    { ...defaultConfig, gate: { ...defaultConfig.gate, bannedPhrases: [] } },
    { ...defaultConfig, route: { ...defaultConfig.route, floor: 0 } },
    { ...defaultConfig, enrich: { ...defaultConfig.enrich, sources: [] } },
    { ...defaultConfig, handoff: { adapter: 'eml' } },
  ];
  for (const config of changes) assert.notEqual(version(config), version());
});

test('a config key nobody has invented yet moves the version too', () => {
  assert.notEqual(version({ ...defaultConfig, tone: 'friendlier' }), version());
});

test('the model id moves the live version, and live is never the fixture version', () => {
  const live = (model) => version(liveConfig({ secret: 's', startedAt: '2026-03-01T09:00:00.000Z', model }));
  assert.notEqual(live('model-a'), live('model-b'));
  assert.notEqual(live('model-a'), version());
});

test('what does not decide a draft does not move the version: clock, ceiling, secret, the approvals', () => {
  const live = (overrides) => version(liveConfig({ secret: 's', startedAt: '2026-03-01T09:00:00.000Z', ...overrides }));
  assert.equal(live({}), live({ startedAt: '2026-04-01T09:00:00.000Z' }), 'when the run began');
  assert.equal(live({}), live({ maxLeads: 25 }), 'how many leads one run may bill');
  assert.equal(live({}), live({ secret: 'another' }), 'and no version is a function of a credential');
  assert.equal(live({}), live({ secret: undefined }), 'so approving needs no credential');
  assert.equal(
    version({ ...defaultConfig, queue: { ...defaultConfig.queue, approvals: [{ x: 1 }], system: { version: 'y' } } }),
    version(),
    'an approval cannot move the version it approves',
  );
});

test('an edited prompt or rule moves the version, because the source files are in the hash', () => {
  const base = version(defaultConfig, { dir: SRC });
  for (const [file, from, to] of [
    ['draft-prompt.mjs', 'You write one short outbound email', 'You write one long outbound email'],
    ['rubric.mjs', 'You are a release gate', 'You are a friendly gate'],
    ['stages/gate.mjs', "code: 'BANNED_PHRASE'", "code: 'BANNED'"],
    ['prose-claims.mjs', 'export function groundProseClaims', 'export  function groundProseClaims'],
  ]) {
    const dir = srcCopy();
    assert.equal(version(defaultConfig, { dir }), base, 'an unedited copy is the same system');
    edited(dir, file, from, to);
    assert.notEqual(version(defaultConfig, { dir }), base, `${file} is covered`);
  }
});

test('a NEW source file is covered without anybody adding it to a list', () => {
  const dir = srcCopy();
  writeFileSync(join(dir, 'stages', 'my-draft.mjs'), 'export const draft = {};\n');
  assert.notEqual(version(defaultConfig, { dir }), version(defaultConfig, { dir: SRC }));
});

test('a swapped or reordered stage moves the version', () => {
  const swapped = pipeline.map((stage) => (stage.name === 'gate' ? { name: 'gate', run: (lead) => ({ status: 'PASS', output: lead, entries: [] }) } : stage));
  assert.notEqual(systemVersion({ config: defaultConfig, stages: swapped }), version());
  assert.notEqual(systemVersion({ config: defaultConfig, stages: [...pipeline].reverse() }), version());
});

test('a checkout with CRLF line endings is the same system', () => {
  const dir = srcCopy();
  const path = join(dir, 'rubric.mjs');
  writeFileSync(path, readFileSync(path, 'utf8').replaceAll('\n', '\r\n'));
  assert.equal(version(defaultConfig, { dir }), version());
});

test('nothing left out of the version can be reached from a stage', () => {
  // The exclusions are the command line, the dashboard, terminal printing and the inbound last mile. If a
  // stage ever imports one of them, it decides something about a draft and has to come back in.
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    for (const match of readFileSync(file, 'utf8').matchAll(/from '(\.[^']+)'/g)) walk(resolve(dirname(file), match[1]));
  };
  for (const entry of ['config.mjs', 'kernel.mjs', 'runner.mjs', 'live/config.mjs', 'live/anthropic.mjs', 'live/http.mjs', 'live/signals.mjs']) {
    walk(join(SRC, entry));
  }
  assert.ok(seen.size > 20, 'the walk really followed the imports');
  for (const file of seen) {
    const name = relative(SRC, file).replaceAll('\\', '/');
    assert.equal(isOutsideTheVersion(name), false, `${name} is reachable from the pipeline and must be hashed`);
  }
  assert.ok(ruleFiles(SRC).includes('stages/gate.mjs'));
  assert.ok(!ruleFiles(SRC).includes('cli.mjs'));
});
