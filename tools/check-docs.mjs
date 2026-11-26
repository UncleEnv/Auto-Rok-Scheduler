// Loss checker for the agent docs. The root CLAUDE.md was slimmed on 2026-11-26 and its
// sections moved verbatim to docs/agents/*.md. This fails if any non-blank line of the
// baseline CLAUDE.md no longer exists in CLAUDE.md, docs/agents/*.md or RokBotWeb/README.md —
// so knowledge can be moved or reworded on purpose, but never silently dropped.
//
//   node tools/check-docs.mjs            # check
//   node tools/check-docs.mjs --list     # also list where each doc's size goes
//
// To retire a fact deliberately, add its exact line to tools/check-docs.allow (one per line).
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE = '2283e19';   // last commit with the full, unsplit CLAUDE.md
const root = fileURLToPath(new URL('..', import.meta.url));
const norm = s => s.replace(/\r/g, '').trim();

const baseline = execSync(`git show ${BASELINE}:CLAUDE.md`, { cwd: root, encoding: 'utf8' })
  .split('\n').map(norm).filter(l => l && !/^#+\s/.test(l) && !/^```/.test(l) && !/^\|?[-|\s]+\|?$/.test(l));

const sources = ['CLAUDE.md', 'RokBotWeb/README.md',
  ...readdirSync(join(root, 'docs/agents')).filter(f => f.endsWith('.md')).map(f => `docs/agents/${f}`)];
const have = new Set(sources.flatMap(f => readFileSync(join(root, f), 'utf8').split('\n').map(norm)));
const allowFile = join(root, 'tools/check-docs.allow');
const allowed = new Set(existsSync(allowFile) ? readFileSync(allowFile, 'utf8').split('\n').map(norm).filter(Boolean) : []);

const missing = [...new Set(baseline)].filter(l => !have.has(l) && !allowed.has(l));
if (process.argv.includes('--list'))
  for (const f of sources) console.log(`${String(readFileSync(join(root, f)).length).padStart(7)}  ${f}`);
if (missing.length) {
  console.error(`check-docs: ${missing.length} line(s) from the baseline CLAUDE.md are gone:`);
  for (const l of missing.slice(0, 40)) console.error('  - ' + l);
  process.exit(1);
}
console.log(`check-docs: OK — all ${new Set(baseline).size} baseline lines are still documented.`);
