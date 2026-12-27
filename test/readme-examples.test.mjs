// README freshness.
//
// Every console block in the README marked with a `verified-block` comment is executed here
// and compared against the real output. A README that goes stale fails the suite in the same
// commit that staled it, rather than three months later in front of someone evaluating the
// repo. Precedent: the gtm-agent-evals readme-examples test.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ELISION, verifiedBlocks, walkReadme } from '../scripts/readme-blocks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'signal-desk.mjs');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');

const blocks = new Map(verifiedBlocks(README).map((block) => [block.name, block]));
const walked = await walkReadme(README);

// The first command of all is also run as a real subprocess with a bare environment, because that is the
// one a stranger types. The rest walk in process, so the approval's instant can be fixed.
function runIn(dir, argv) {
  return execFileSync(process.execPath, [BIN, ...argv.slice(2)], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir },
  }).replace(/\n$/, '');
}

test('the README declares the verified blocks this test knows how to check, in the order a reader types them', () => {
  assert.deepEqual([...blocks.keys()], [
    'run', 'approve-system', 'run-approved', 'explain-pass', 'explain-refuse', 'replay', 'dashboard',
  ]);
});

test('every verified block invokes the real bin path', () => {
  for (const [name, block] of blocks) {
    assert.deepEqual(block.argv.slice(0, 2), ['node', 'bin/signal-desk.mjs'], `block ${name}`);
  }
});

test('README: the first run matches what a fresh clone prints, as a real subprocess', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-desk-readme-'));
  try {
    assert.equal(runIn(dir, blocks.get('run').argv), blocks.get('run').body);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [name, block] of blocks) {
  test(`README: the ${name} example matches the real output`, () => {
    const { code, output } = walked.get(name);
    assert.equal(code, 0, output);
    const parts = `\n${block.body}\n`.split(`\n${ELISION}\n`);
    if (parts.length === 1) {
      assert.equal(output, block.body);
      return;
    }
    // A block that leaves lines out: every part it does show is there, whole, in order, from the first
    // line to the last.
    const real = `\n${output}\n`;
    assert.ok(real.startsWith(parts[0]), `${name} starts as shown`);
    assert.ok(real.endsWith(parts.at(-1)), `${name} ends as shown`);
    let at = 0;
    for (const part of parts) {
      const found = real.indexOf(part, at);
      assert.notEqual(found, -1, `${name} prints:\n${part}`);
      at = found + part.length;
    }
  });
}

test('the README says per-draft approval is an option, and how to switch it on', () => {
  assert.match(README, /Set `queue\.approval` to `'per-draft'` in `src\/config\.mjs`, or export `SIGNAL_DESK_APPROVAL=per-draft`/);
});

// --- claims the README makes that the code has to keep -------------------------------

test('the README run id matches the one the pipeline actually produces', async () => {
  const { executeFixtureRun } = await import('../src/runner.mjs');
  const { run_id } = await executeFixtureRun();
  assert.ok(README.includes(run_id), `README references the current run id ${run_id}`);
});

test('every CLI verb the README shows actually exists', async () => {
  const { USAGE } = await import('../src/cli.mjs');
  for (const verb of ['run', 'run --live', 'approve-system', 'queue', 'approve', 'reject', 'explain', 'replay', 'dashboard', 'dlq']) {
    assert.ok(USAGE.includes(verb), `usage documents ${verb}`);
    assert.ok(README.includes(`bin/signal-desk.mjs ${verb}`), `README shows ${verb}`);
  }
});

test('every verb the CLI dispatches is one the README shows', async () => {
  // The other direction. A verb that works but is documented nowhere is as much a gap as a
  // verb the README promises and the CLI does not have.
  const { main } = await import('../src/cli.mjs');
  // A temp runs directory, because `run` genuinely runs. Pointing it at the repo let this test
  // write artifacts into the working tree, where a stale export from an earlier commit then
  // tripped the clobber guard. A test must not leave anything behind in the checkout.
  const dir = mkdtempSync(join(tmpdir(), 'signal-desk-verbs-'));
  try {
    for (const verb of ['run', 'approve-system', 'queue', 'approve', 'reject', 'explain', 'replay', 'dashboard', 'dlq']) {
      const lines = [];
      await main({
        argv: [verb],
        out: () => {},
        err: (line) => lines.push(line),
        cwd: dir,
        env: { SIGNAL_DESK_RUNS_DIR: join(dir, 'runs') },
      });
      assert.ok(
        !lines.some((line) => line.includes(`unknown verb: ${verb}`)),
        `${verb} is dispatched by the CLI, not just documented`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README does not advertise a verb this milestone has not built', () => {
  // approve and reject moved OUT of this list in M2, dashboard in M3, and `run --live` and `dlq`
  // in M4, each in the commit that built it. The list is empty because this milestone is the last
  // one the design names, so the README now advertises nothing unbuilt. `send` is covered by the
  // test below and never leaves it, because sending is non-scope in every milestone.
  for (const verb of []) {
    assert.ok(
      !README.includes(`bin/signal-desk.mjs ${verb}`),
      `README does not show the unbuilt verb ${verb} as runnable`,
    );
  }
});

test('the CLI refuses a verb it has not built, rather than doing something surprising', async () => {
  const { main } = await import('../src/cli.mjs');
  // `send` is non-scope in EVERY milestone, so unlike dashboard it never leaves this list.
  for (const verb of ['send', 'transmit']) {
    const lines = [];
    const code = await main({ argv: [verb], out: () => {}, err: (line) => lines.push(line), cwd: ROOT, env: {} });
    assert.notEqual(code, 0, `${verb} exits non-zero`);
    assert.ok(lines.some((line) => line.includes(`unknown verb: ${verb}`)));
  }
});

test('the README states the node version the package requires', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const major = pkg.engines.node.replace(/[^0-9]/g, '');
  assert.ok(README.includes(`Node ${major}`), `README names Node ${major}, matching package.json`);
});

test('the README states the repository the clone line points at', () => {
  assert.match(README, /git clone https:\/\/github\.com\/derrtaderr\/outreach-email-generator\.git/);
});

test('the README scripts it tells you to run are real npm scripts', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  for (const script of ['test', 'golden:update', 'readme:update']) {
    assert.ok(pkg.scripts[script], `package.json defines ${script}`);
    assert.ok(README.includes(`npm run ${script}`) || README.includes(`npm ${script}`));
  }
});

test('the usage text advertises no invocation that fails in a fresh clone', async () => {
  // There is no install step, so `signal-desk` is not on PATH. Any instruction printed in the
  // bare form sends a reader straight into "command not found", which is how M1's next-step
  // hint went wrong.
  const { USAGE } = await import('../src/cli.mjs');
  // An INVOCATION is the tool name followed by a verb. The first line of the usage text is a
  // title that happens to start with the tool's name, which is not an instruction to type.
  const verbs = ['run', 'queue', 'approve', 'reject', 'explain', 'replay', 'dashboard'];
  for (const line of USAGE.split('\n')) {
    const trimmed = line.trim();
    for (const verb of verbs) {
      assert.ok(
        !trimmed.startsWith(`signal-desk ${verb}`),
        `usage advertises a bare invocation that will not run: "${trimmed}"`,
      );
    }
  }
});
