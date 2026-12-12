// Company-details robot, step 1: pick every IPO without company details, find each one's offer
// document (SEBI's public list of RHPs first; the Abridged Prospectus there is short and has every
// part we show), and turn it into text pages for Claude in work/<SYMBOL>/.
// IPOs not found on SEBI (most SME IPOs) get work/<SYMBOL>/meta.json without doc.pdf: the workflow
// then asks Claude to find the document (prompts/find.md) and runs `prepare.mjs --convert`.
// Run: node scripts/company/prepare.mjs [--symbol X] [--max N]   |   node scripts/company/prepare.mjs --convert
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sameCompany, toPages } from './lib.mjs';

const OUT = 'src/data/company';
const WORK = 'work';
const API = `${process.env.API_BASE_URL ?? 'https://api.ipolagao.com'}/api/v1`;
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; ipolagao-build)' };
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };

/** doc.pdf -> doc.txt (raw, for the checks) and pages.txt (with page markers, for Claude). */
function convert(dir) {
  execFileSync('pdftotext', ['-layout', join(dir, 'doc.pdf'), join(dir, 'doc.txt')]);
  const pages = toPages(readFileSync(join(dir, 'doc.txt'), 'utf8'));
  writeFileSync(join(dir, 'pages.txt'), pages.map((p, i) => `=== PAGE ${i + 1} ===\n${p}`).join('\n'));
  console.log(`[company] ${dir}: ${pages.length} pages`);
}


/** SEBI's latest RHP filings: [{ name, page, abridged }] (public page, no login). */
async function sebiList() {
  const url = 'https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=3&ssid=15&smid=11';
  const html = await (await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) })).text();
  const out = [];
  for (const m of html.matchAll(/<a href="([^"]+\.html)"[^>]*title="([^"]*)"/g)) {
    const [, page, title] = m;
    const name = title.split(/\s*[-–]\s*(RHP|Corrigendum|Addendum)/)[0].trim();
    if (!/[-–]\s*RHP\b/.test(title.split('<br>')[0])) continue; // skip corrigenda and addenda
    const abridged = title.match(/href=\s*'([^']+\.pdf)'/i)?.[1];
    out.push({ name, page, abridged: abridged && encodeURI(decodeURI(abridged)) });
  }
  return out;
}

/** The RHP PDF linked from a SEBI filing page. */
async function rhpPdf(page) {
  const html = await (await fetch(page, { headers: UA, signal: AbortSignal.timeout(30000) })).text();
  return html.match(/file=(https:\/\/www\.sebi\.gov\.in\/[^'"&]+\.pdf)/i)?.[1] ?? null;
}

async function download(url, file) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 4).toString() !== '%PDF') throw new Error(`not a PDF: ${url}`);
  writeFileSync(file, buf);
}

// Sites an offer document may come from when Claude found it (prompts/find.md); anything else is ignored.
const HOSTS = /(^|\.)(sebi\.gov\.in|nseindia\.com|bseindia\.com|bsesme\.com)$/;

if (process.argv.includes('--convert')) {
  for (const s of existsSync(WORK) ? readdirSync(WORK) : []) {
    const dir = join(WORK, s);
    const found = existsSync(join(dir, 'found.json')) ? JSON.parse(readFileSync(join(dir, 'found.json'), 'utf8')) : null;
    if (found?.url && !existsSync(join(dir, 'doc.pdf'))) {
      try {
        const u = new URL(found.url);
        // shortcut: only exchange and SEBI hosts; lead-manager sites are skipped until we see which ones SME IPOs need.
        if (u.protocol !== 'https:' || !HOSTS.test(u.hostname)) throw new Error(`host not allowed: ${u.hostname}`);
        await download(u.href, join(dir, 'doc.pdf'));
      } catch (e) { console.warn(`[company] ${s}: ${e.message}`); }
    }
    if (existsSync(join(dir, 'doc.pdf')) && !existsSync(join(dir, 'pages.txt'))) {
      try { convert(dir); } catch (e) { console.warn(`[company] ${s}: not a readable PDF (${e.message})`); }
    }
  }
  process.exit(0);
}

const res = await fetch(`${API}/ipos?status=open,upcoming,closed&limit=100`, { signal: AbortSignal.timeout(30000) });
if (!res.ok) throw new Error(`API ${res.status}`);
const rank = { open: 0, upcoming: 1, closed: 2 };
const want = arg('--symbol');
const todo = (await res.json()).data.items
  .filter((x) => (want ? x.symbol === want : !existsSync(join(OUT, `${x.symbol}.json`))))
  .sort((a, b) => rank[a.status] - rank[b.status] || String(b.open_date).localeCompare(String(a.open_date)))
  .slice(0, Number(arg('--max') ?? Infinity));
if (!todo.length) { console.log('[company] nothing to do'); process.exit(0); }

let sebi = [];
try { sebi = await sebiList(); } catch (e) { console.warn(`[company] SEBI list unavailable: ${e.message}`); }

for (const x of todo) {
  const dir = join(WORK, x.symbol);
  mkdirSync(dir, { recursive: true });
  const meta = { symbol: x.symbol, company_name: x.company_name, board: x.board, status: x.status, open_date: x.open_date, source: null };
  const hit = sebi.find((s) => sameCompany(s.name, x.company_name));
  try {
    if (hit?.abridged) {
      await download(hit.abridged, join(dir, 'doc.pdf'));
      meta.source = { url: hit.abridged, kind: 'abridged', filing: hit.page };
    } else if (hit) {
      const pdf = await rhpPdf(hit.page);
      if (pdf) { await download(pdf, join(dir, 'doc.pdf')); meta.source = { url: pdf, kind: 'rhp', filing: hit.page }; }
    }
  } catch (e) {
    console.warn(`[company] ${x.symbol}: ${e.message}`);
  }
  if (meta.source) convert(dir);
  else console.log(`[company] ${x.symbol}: not on SEBI's list, Claude will search for it`);
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}
