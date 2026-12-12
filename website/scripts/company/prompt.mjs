// Prints a prompt from prompts/<name>.md filled in for one IPO: node scripts/company/prompt.mjs extract work/X
// Claude runs inside work/<SYMBOL>/, so the prompts use "." for that folder.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [name, dir] = process.argv.slice(2);
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
const fill = { DIR: '.', NAME: meta.company_name, SYMBOL: meta.symbol, BOARD: meta.board, OPEN: meta.open_date ?? 'not announced' };
const text = readFileSync(new URL(`prompts/${name}.md`, import.meta.url), 'utf8');
process.stdout.write(text.replace(/\{\{(\w+)\}\}/g, (_, k) => fill[k]));
