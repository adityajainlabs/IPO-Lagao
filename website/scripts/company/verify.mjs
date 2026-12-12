// Company-details robot, last step: run every check in lib.mjs on Claude's extract.json and save only
// the parts that pass to src/data/company/<SYMBOL>.json. What was dropped, and why, goes to
// work/report.md, which the workflow posts as a GitHub issue.
// Run: node scripts/company/verify.mjs
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toPages, verify } from './lib.mjs';

const OUT = 'src/data/company';
const WORK = 'work';
const API = `${process.env.API_BASE_URL ?? 'https://api.ipolagao.com'}/api/v1`;
const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

mkdirSync(OUT, { recursive: true });
const report = [];
for (const s of existsSync(WORK) ? readdirSync(WORK) : []) {
  const dir = join(WORK, s);
  const meta = read(join(dir, 'meta.json'));
  if (!meta) continue;
  const source = meta.source ?? (read(join(dir, 'found.json'))?.url ? read(join(dir, 'found.json')) : null);
  if (!source || !existsSync(join(dir, 'doc.txt'))) {
    // Closed IPOs are not searched again: save an empty file so tomorrow's run skips them.
    if (meta.status === 'closed') writeFileSync(join(OUT, `${s}.json`), `${JSON.stringify({ symbol: s, company_name: meta.company_name, source: null, checked: today, skipped: [{ part: 'all', why: 'offer document not found' }] }, null, 2)}\n`);
    report.push(`- **${s}**: offer document not found${meta.status === 'closed' ? '; not searched again' : ' yet; will try again tomorrow'}.`);
    continue;
  }
  let extract;
  try { extract = read(join(dir, 'extract.json')); } catch { extract = null; }
  if (!extract) { report.push(`- **${s}**: Claude did not write extract.json (limit reached or error); will try again tomorrow.`); continue; }
  let disputed = [];
  try { disputed = read(join(dir, 'check.json'))?.disputed ?? null; } catch { disputed = null; }
  // No second reading means nothing is confirmed: publish nothing, try again tomorrow.
  if (!Array.isArray(disputed)) { report.push(`- **${s}**: second check did not run; will try again tomorrow.`); continue; }

  const list = await (await fetch(`${API}/ipos?status=open,upcoming,closed,listed&limit=100`)).json();
  const sum = list.data.items.find((x) => x.symbol === s);
  const ipo = sum ? ((r) => r.data ?? r)(await (await fetch(`${API}/ipos/${sum.id}`)).json()) : meta;

  const pages = toPages(readFileSync(join(dir, 'doc.txt'), 'utf8'));
  const { out, skipped } = verify(extract, pages, ipo, disputed);
  if (skipped.some((k) => k.part === 'all')) {
    report.push(`- **${s}**: ${skipped[0].why}. Nothing published.`);
    continue;
  }
  const file = { symbol: s, company_name: ipo.company_name, source: { url: source.url, kind: source.kind, filing: source.filing ?? null }, checked: today, ...out, skipped };
  writeFileSync(join(OUT, `${s}.json`), `${JSON.stringify(file, null, 2)}\n`);
  console.log(`[company] ${s}: published ${Object.keys(out).join(', ') || 'nothing'}; dropped ${skipped.map((k) => k.part).join(', ') || 'nothing'}`);
  if (skipped.length) report.push(`- **${s}**: published ${Object.keys(out).join(', ') || 'nothing'}. Not shown:\n${skipped.map((k) => `  - ${k.part}: ${k.why}`).join('\n')}`);
}
if (report.length) writeFileSync(join(WORK, 'report.md'), `Company details robot, ${today}\n\n${report.join('\n')}\n`);
