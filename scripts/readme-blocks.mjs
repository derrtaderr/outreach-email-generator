// The README's verified console blocks, as one walk a reader could type in this order.
//
// test/readme-examples.test.mjs compares each block with this walk, and scripts/update-readme.mjs
// rewrites the blocks from it. One walk for both, so the two cannot disagree about what to run.
//
// The clock is fixed because the approval records an instant, and that instant is an input to every run
// after it. A reader's own run id therefore differs from the README's once they approve. The README says so.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { main } from '../src/cli.mjs';

const APPROVED_AT = '2026-03-01T08:55:00.000Z';

// A line that says "..." in a README block stands for output the README leaves out.
export const ELISION = '  ...';

/** [{ name, argv, body }] for every marked block, in README order. */
export function verifiedBlocks(readme) {
  const pattern = /<!-- verified-block: ([a-z0-9-]+) -->\n```console\n\$ (.*)\n([\s\S]*?)\n?```/g;
  return [...readme.matchAll(pattern)].map(([, name, command, body]) => ({ name, argv: command.trim().split(/\s+/), body }));
}

/** Runs the README's own commands in order in one fresh directory. Returns name -> { code, output }. */
export async function walkReadme(readme) {
  const cwd = mkdtempSync(join(tmpdir(), 'signal-desk-readme-'));
  const results = new Map();
  try {
    for (const { name, argv } of verifiedBlocks(readme)) {
      const lines = [];
      const print = (line) => lines.push(line);
      const code = await main({ argv: argv.slice(2), cwd, env: {}, out: print, err: print, now: () => APPROVED_AT });
      results.set(name, { code, output: lines.join('\n') });
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return results;
}
