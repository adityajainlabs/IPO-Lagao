// node scripts/company/company.test.mjs
import assert from 'node:assert/strict';
import { onPage, parseNum, quoteOnPage, sameCompany, toPages, verify } from './lib.mjs';

assert.equal(parseNum('12,937.67'), 12937.67);
assert.equal(parseNum('(1,488.81)'), -1488.81);
assert.equal(parseNum('−5.07'), -5.07);
assert.equal(parseNum('[●]'), null);
assert.equal(parseNum('42.5%'), 42.5);
assert.ok(sameCompany('ATOMBERG TECHNOLOGIES LIMITED', 'Atomberg Technologies Ltd.'));
assert.ok(!sameCompany('Atomberg Technologies Limited', 'Veritas Finance Limited'));
assert.deepEqual(toPages('a\fb\f'), ['a', 'b']);

const pages = toPages([
  'ATOMBERG TECHNOLOGIES LIMITED\nThe Offer is being made pursuant to Regulation 6(2) of the SEBI ICDR Regulations as our Company does not fulfil\n',
  '(in ₹ million)\n Revenue from operations   12,937.67   9,595.12\n Restated profit after tax  (1,488.81)  (1,174.05)\n Total borrowings  2,575.28  1,763.13\n Diluted EPS (3.09) (2.62)\n',
  'Our Company designs and sells energy-efficient fans and home appliances across India.\n Repayment of borrowings    900.00\n Brand marketing   1,300.00\n Fresh Issue aggregating up to ₹4,250.00 million\n',
  'The promoters are Manoj Kumar Meena and Sibabrata Das, holding 42.15% before and 35.10% after.\n',
].join('\f'));
assert.ok(onPage(pages, 2, '12,937.67'));
assert.ok(!onPage(pages, 3, '12,937.67'));
assert.ok(quoteOnPage(pages, 3, 'designs and sells energy-efficient fans'));

const ipo = { company_name: 'Atomberg Technologies Limited', board: 'mainboard', fresh_issue_amount: null };
const hi = 'हिंदी';
const good = {
  company_name: 'ATOMBERG TECHNOLOGIES LIMITED',
  about: { en: 'Makes energy-saving fans.', hi, page: 3, quote: 'designs and sells energy-efficient fans and home appliances' },
  financials: { unit: 'million', periods: [
    { period: 'FY2026', months: 12, page: 2, revenue: '12,937.67', profit: '(1,488.81)', debt: '2,575.28', net_worth: null, eps: '(3.09)' },
  ] },
  promoters: { names: ['Manoj Kumar Meena', 'Sibabrata Das'], page: 4, pre_pct: '42.15', post_pct: '35.10' },
  objects: { unit: 'million', page: 3, fresh_amount: '4,250.00', items: [
    { en: 'Repay loans', hi, amount: '900.00' }, { en: 'Marketing', hi, amount: '1,300.00' }, { en: 'General use', hi, amount: null },
  ] },
  regulation: { rule: '6(2)', page: 1, quote: 'The Offer is being made pursuant to Regulation 6(2)' },
};

// Everything right: published, converted to ₹ crore.
let r = verify(good, pages, ipo);
assert.deepEqual(r.skipped, []);
assert.equal(r.out.financials[0].revenue, 1293.77);
assert.equal(r.out.financials[0].profit, -148.88);
assert.equal(r.out.financials[0].eps, -3.09);
assert.equal(r.out.objects.fresh_crore, 425);
assert.equal(r.out.objects.items[0].crore, 90);
assert.equal(r.out.regulation.rule, '6(2)');

// A number that is not on its page drops that whole part, nothing else.
const bad = structuredClone(good);
bad.financials.periods[0].revenue = '12,973.67';
r = verify(bad, pages, ipo);
assert.equal(r.out.financials, undefined);
assert.match(r.skipped[0].why, /not found on page 2/);
assert.ok(r.out.about && r.out.objects);

// Sanity checks.
const p1 = structuredClone(good); p1.promoters.post_pct = '42.15'; p1.promoters.pre_pct = '35.10';
assert.match(verify(p1, pages, ipo).skipped[0].why, /after the IPO is above/);
const o1 = structuredClone(good); o1.objects.fresh_amount = '900.00';
assert.match(verify(o1, pages, ipo).skipped[0].why, /above the fresh issue/);
const a1 = structuredClone(good); a1.about.quote = 'designs and sells nuclear reactors to everyone';
assert.match(verify(a1, pages, ipo).skipped[0].why, /quote not found/);
const h1 = structuredClone(good); h1.about.hi = 'not hindi';
assert.match(verify(h1, pages, ipo).skipped[0].why, /Hindi/);
assert.match(verify(good, pages, { ...ipo, board: 'sme' }).skipped[0].why, /only for mainboard/);
assert.match(verify(good, pages, { ...ipo, fresh_issue_amount: 500e7 }).skipped[0].why, /differs from our data/);

// The second reader's dispute drops the part; a document for another company publishes nothing.
r = verify(good, pages, ipo, [{ part: 'promoters', why: 'pre_pct is the promoter group only' }]);
assert.equal(r.out.promoters, undefined);
assert.ok(r.out.financials);
r = verify({ ...good, company_name: 'Veritas Finance Limited' }, pages, ipo);
assert.deepEqual(r.out, {});
assert.equal(r.skipped[0].part, 'all');

console.log('company checks: all pass');
