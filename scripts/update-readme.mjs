#!/usr/bin/env node
// Rewrites the README's verified console blocks from real output. Run with `npm run readme:update`,
// after `npm run golden:update`, in the same commit as the change that moved them.
//
// A block that leaves lines out keeps its shape. Only the hashes in it are refreshed, because a script
// cannot know which lines the author meant to show.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ELISION, verifiedBlocks, walkReadme } from './readme-blocks.mjs';

const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'README.md');
let readme = readFileSync(path, 'utf8');
const fresh = await walkReadme(readme);
const oldIds = new Map();

for (const { name, argv, body } of verifiedBlocks(readme)) {
  const { output } = fresh.get(name);
  const version = output.match(/system-[0-9a-f]{16}/)?.[0];
  const next = body.split('\n').includes(ELISION) ? body.replace(/system-[0-9a-f]{16}/g, version) : output;
  const before = body.match(/run-[0-9a-f]{12}/)?.[0];
  const after = next.match(/run-[0-9a-f]{12}/)?.[0];
  if (before !== undefined && after !== undefined) oldIds.set(before, after);
  const block = (text) => `<!-- verified-block: ${name} -->\n\`\`\`console\n$ ${argv.join(' ')}\n${text}\n\`\`\``;
  readme = readme.replace(block(body), () => block(next));
}
// Run ids quoted elsewhere, such as in the replay command, follow the block they came from.
for (const [before, after] of oldIds) readme = readme.replaceAll(before, after);

writeFileSync(path, readme);
console.log(`wrote ${fresh.size} verified block(s) in README.md`);
