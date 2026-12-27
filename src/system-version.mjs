// The system version: one hash over everything that decides what a draft says or whether it passes.
//
// A person approves this hash once. After that, code checks every draft. So the hash has one job, and
// it fails in one direction only: anything LEFT OUT of it can change without anybody approving the
// change. That is why it covers everything by default and names what it leaves out, rather than
// listing what it covers. A config key or a source file added tomorrow is covered tomorrow.
//
// What is in it:
//   the config      templates, thresholds, banned phrases, sources, rubric criteria, the model id
//   the source      every file under src/, which is where the prompts and the rules are written
//   the stages      their order and their code, so a stage passed in from elsewhere counts too
//
// What is left out, and why each one is safe to leave out:
//   clock           when a run began says nothing about what it writes
//   limits          how many leads one run may bill
//   ingest.secret   no version is a function of a credential
//   queue.approvals, queue.system   an approval cannot move the version it approves
//   the files in OUTSIDE   printing, the dashboard and the inbound last mile. No stage can reach
//                          them, and test/system-version.test.mjs walks the imports to prove it
//
// A comment edit in a rule file moves the version. That is accepted: telling a comment from a rule
// takes a parser, and a parser that is wrong once lets a rule change through unapproved.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonical } from './canonical.mjs';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

const OUTSIDE = Object.freeze(['cli.mjs', 'dashboard.mjs', 'terminal.mjs', 'inbound/']);

export function isOutsideTheVersion(name) {
  return OUTSIDE.some((entry) => (entry.endsWith('/') ? name.startsWith(entry) : name === entry));
}

/** Every hashed source file, as sorted paths relative to `dir` with forward slashes. */
export function ruleFiles(dir = SRC_DIR) {
  const walk = (prefix) =>
    readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) return walk(`${name}/`);
      return name.endsWith('.mjs') ? [name] : [];
    });
  return walk('').filter((name) => !isOutsideTheVersion(name)).sort();
}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

function versionedConfig(config) {
  const { clock, limits, ingest = {}, queue = {}, ...rest } = config;
  const { secret, ...ingestRules } = ingest;
  const { approvals, system, ...queueRules } = queue;
  return { ...rest, ingest: ingestRules, queue: queueRules };
}

export function systemVersion({ config, stages, dir = SRC_DIR }) {
  const digest = sha256(
    canonical({
      config: versionedConfig(config),
      stages: stages.map((stage) => ({ name: stage.name, code: sha256(String(stage.run)) })),
      // Line endings are normalised, so one commit is one version on every machine.
      source: ruleFiles(dir).map((name) => [
        name,
        sha256(readFileSync(join(dir, name), 'utf8').replaceAll('\r\n', '\n')),
      ]),
    }),
  );
  return `system-${digest.slice(0, 16)}`;
}
