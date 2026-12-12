// Pure helpers for the company-details robot (tested in scripts/company/company.test.mjs).
// The robot: prepare.mjs finds the offer document, Claude reads it (prompts/*.md) and writes
// extract.json, a second Claude pass writes check.json, then verify.mjs keeps only the parts that
// pass every check below and saves them to src/data/company/<SYMBOL>.json for the IPO page.

/** pdftotext output -> pages (page 1 is index 0). pdftotext ends each page with a form feed. */
export const toPages = (text) => text.split('\f').slice(0, text.endsWith('\f') ? -1 : undefined);

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();
// Letters and digits only: tolerant of line breaks, hyphens and quote styles inside a quoted sentence.
const bare = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** "12,937.67" -> 12937.67, "(1,488.81)" or "-1,488.81" -> -1488.81; null when it is not a plain number. */
export function parseNum(text) {
  if (typeof text !== 'string') return null;
  let t = text.replace(/[₹\s,]/g, '').replace(/^Rs\.?/i, '').replace(/%$/, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (/^[-−–]/.test(t)) { neg = true; t = t.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return (neg ? -1 : 1) * Number(t);
}

/** True when the printed text is on that page (1-based), ignoring spacing. */
export function onPage(pages, page, text) {
  const p = pages[page - 1];
  return p != null && typeof text === 'string' && text.trim() !== '' && squash(p).includes(squash(text));
}

/** True when a quoted sentence is on that page, ignoring spacing, case and punctuation. */
export function quoteOnPage(pages, page, quote) {
  const p = pages[page - 1];
  return p != null && typeof quote === 'string' && bare(quote).length >= 20 && bare(p).includes(bare(quote));
}

/** "Atomberg Technologies Ltd." and "ATOMBERG TECHNOLOGIES LIMITED" are the same company. */
export function sameCompany(a, b) {
  const n = (s) => bare(String(s).replace(/\b(limited|ltd|private|pvt|india)\b\.?/gi, ''));
  const x = n(a), y = n(b);
  return x.length >= 3 && y.length >= 3 && (x === y || x.includes(y) || y.includes(x));
}

/** Rupee unit of the document's tables -> multiplier to ₹ crore. */
export const TO_CRORE = { crore: 1, lakh: 0.01, lakhs: 0.01, million: 0.1, thousand: 0.0001 };

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const isHindi = (s) => typeof s === 'string' && /[ऀ-ॿ]/.test(s);
const shortText = (s, max) => typeof s === 'string' && s.trim().length >= 3 && s.length <= max;

/** One plain-language line: English and Hindi, and the quoted sentence it is based on. */
function line(x, pages, max = 400) {
  if (!x || !Number.isInteger(x.page)) return 'no page';
  if (!shortText(x.en, max) || !isHindi(x.hi) || x.hi.length > max * 2) return 'English or Hindi text missing or too long';
  if (!quoteOnPage(pages, x.page, x.quote)) return `quote not found on page ${x.page}`;
  return null;
}

/** A printed number with its page -> the number, or an error string. */
function printed(text, page, pages, what) {
  const v = parseNum(text);
  if (v == null) return `${what}: "${text}" is not a number`;
  if (!onPage(pages, page, text)) return `${what}: "${text}" not found on page ${page}`;
  return v;
}

/** Each part of extract.json -> its checked, rupee-crore form, or the reason it was dropped. */
export const CHECKS = {
  about(x, pages) {
    const e = line(x, pages, 600);
    return e ?? { en: x.en.trim(), hi: x.hi.trim(), page: x.page };
  },

  strengths(xs, pages) {
    if (!Array.isArray(xs) || !xs.length) return 'empty';
    const out = [];
    for (const [i, x] of xs.slice(0, 5).entries()) {
      const e = line(x, pages, 250);
      if (e) return `item ${i + 1}: ${e}`;
      out.push({ en: x.en.trim(), hi: x.hi.trim(), page: x.page });
    }
    return out;
  },

  financials(x, pages) {
    const f = TO_CRORE[String(x?.unit).toLowerCase()];
    if (!f) return `unknown unit "${x?.unit}"`;
    const rows = x.periods;
    if (!Array.isArray(rows) || !rows.length || rows.length > 5) return 'no periods';
    if (!rows.some((r) => r.months === 12)) return 'no full financial year';
    const out = [];
    for (const r of rows) {
      if (!Number.isInteger(r.page)) return 'no page';
      if (!new RegExp(x.unit, 'i').test(pages[r.page - 1] ?? '')) return `unit "${x.unit}" not on page ${r.page}`;
      if (!/^(FY\d{4}|H1 FY\d{4}|\d{1,2}M FY\d{4})$/.test(r.period)) return `period "${r.period}"`;
      const row = { period: r.period, months: r.months, page: r.page };
      for (const k of ['revenue', 'profit', 'debt', 'net_worth', 'eps']) {
        if (r[k] == null) { row[k] = null; continue; }
        const v = printed(r[k], r.page, pages, `${r.period} ${k}`);
        if (typeof v === 'string') return v;
        row[k] = k === 'eps' ? v : round(v * f);
      }
      if (row.revenue == null || row.profit == null) return `${r.period}: revenue or profit missing`;
      if (row.revenue <= 0) return `${r.period}: revenue not above zero`;
      if (row.profit > row.revenue) return `${r.period}: profit above revenue`;
      if (row.debt != null && row.debt < 0) return `${r.period}: negative debt`;
      out.push(row);
    }
    return out;
  },

  promoters(x, pages) {
    if (!x || !Number.isInteger(x.page)) return 'no page';
    const names = Array.isArray(x.names) ? x.names.filter((n) => shortText(n, 120)) : [];
    if (!names.length) return 'no names';
    const namesOn = bare(pages[(x.names_page ?? x.page) - 1] ?? '');
    for (const n of names) if (!namesOn.includes(bare(n))) return `name "${n}" not found`;
    const pre = x.pre_pct == null ? null : printed(x.pre_pct, x.page, pages, 'holding before');
    const post = x.post_pct == null ? null : printed(x.post_pct, x.page, pages, 'holding after');
    if (typeof pre === 'string') return pre;
    if (typeof post === 'string') return post;
    for (const v of [pre, post]) if (v != null && (v <= 0 || v > 100)) return 'holding not between 0 and 100%';
    if (pre != null && post != null && post > pre + 0.01) return 'holding after the IPO is above holding before';
    return { names, pre_pct: pre, post_pct: post, page: x.page };
  },

  objects(x, pages, ipo) {
    const f = TO_CRORE[String(x?.unit).toLowerCase()];
    if (!f) return `unknown unit "${x?.unit}"`;
    if (!Array.isArray(x.items) || !x.items.length || !Number.isInteger(x.page)) return 'no items';
    const fresh = x.fresh_amount == null ? null : printed(x.fresh_amount, x.fresh_page ?? x.page, pages, 'fresh issue');
    if (typeof fresh === 'string') return fresh;
    const items = [];
    for (const it of x.items) {
      if (!shortText(it.en, 200) || !isHindi(it.hi)) return 'item text missing';
      let amount = null;
      if (it.amount != null) {
        const v = printed(it.amount, x.page, pages, `"${it.en}"`);
        if (typeof v === 'string') return v;
        if (v <= 0) return `"${it.en}" not above zero`;
        amount = round(v * f);
      }
      items.push({ en: it.en.trim(), hi: it.hi.trim(), crore: amount });
    }
    const freshCr = fresh == null ? null : round(fresh * f);
    const sum = items.reduce((s, i) => s + (i.crore ?? 0), 0);
    if (freshCr != null && sum > freshCr * 1.01) return `uses add up to ₹${round(sum)} Cr, above the fresh issue of ₹${freshCr} Cr`;
    // Our API's fresh-issue amount (rupees) must agree when both are known.
    if (freshCr != null && ipo?.fresh_issue_amount && Math.abs(ipo.fresh_issue_amount / 1e7 - freshCr) > freshCr * 0.02) return `fresh issue ₹${freshCr} Cr differs from our data`;
    return { items, fresh_crore: freshCr, page: x.page };
  },

  // Mainboard quota follows from the SEBI rule the issue is made under (ICDR 6(1) or 6(2)).
  regulation(x, pages, ipo) {
    if (ipo?.board !== 'mainboard') return 'only for mainboard';
    if (!x || !['6(1)', '6(2)'].includes(x.rule)) return `rule "${x?.rule}"`;
    if (!Number.isInteger(x.page) || !onPage(pages, x.page, x.rule) || !quoteOnPage(pages, x.page, x.quote)) return 'rule not found on its page';
    return { rule: x.rule, page: x.page };
  },

  risks(xs, pages) {
    if (!Array.isArray(xs) || !xs.length) return 'empty';
    const out = [];
    for (const [i, x] of xs.slice(0, 6).entries()) {
      const e = line(x, pages, 250);
      if (e) return `item ${i + 1}: ${e}`;
      out.push({ en: x.en.trim(), hi: x.hi.trim(), page: x.page });
    }
    return out;
  },
};

/**
 * extract.json (+ the second reader's disputes) -> what is safe to publish.
 * A part is published whole or not at all, so no half-checked table reaches the page.
 */
export function verify(extract, pages, ipo, disputed = []) {
  const out = {};
  const skipped = [];
  if (!sameCompany(extract?.company_name, ipo.company_name)) {
    return { out, skipped: [{ part: 'all', why: `document is for "${extract?.company_name}", not ${ipo.company_name}` }] };
  }
  if (!bare(pages.slice(0, 3).join(' ')).includes(bare(String(extract.company_name).replace(/\b(limited|ltd)\b\.?/gi, '')))) {
    return { out, skipped: [{ part: 'all', why: 'company name not on the first pages of the document' }] };
  }
  for (const [part, check] of Object.entries(CHECKS)) {
    if (extract[part] == null) continue;
    const d = disputed.find((p) => p.part === part);
    if (d) { skipped.push({ part, why: `second reader disagreed: ${d.why}` }); continue; }
    let r;
    try { r = check(extract[part], pages, ipo); } catch (e) { r = `check failed: ${e.message}`; }
    if (typeof r === 'string') skipped.push({ part, why: r });
    else out[part] = r;
  }
  return { out, skipped };
}
