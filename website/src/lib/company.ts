// Company details read from each IPO's offer document by the company robot (scripts/company/),
// saved in src/data/company/<SYMBOL>.json after every automatic check passed. Numbers are ₹ crore.
// The figures below that are not in the file (P/E, quota, anchor lock-in) are worked out here from
// our own IPO data, so they are never the AI's.
import type { IpoDetail } from '../types/api';
import { addDaysIso } from './utils/format';

type Line = { en: string; hi: string; page: number };
export interface Company {
  symbol: string;
  company_name: string;
  source: { url: string; kind: 'abridged' | 'rhp' | 'drhp'; filing: string | null } | null;
  checked: string;
  about?: Line;
  strengths?: Line[];
  financials?: { period: string; months: number; revenue: number; profit: number; debt: number | null; net_worth: number | null; eps: number | null; page: number }[];
  promoters?: { names: string[]; pre_pct: number | null; post_pct: number | null; page: number };
  objects?: { items: { en: string; hi: string; crore: number | null }[]; fresh_crore: number | null; page: number };
  regulation?: { rule: '6(1)' | '6(2)'; page: number };
  risks?: Line[];
}

const files = import.meta.glob<Company>('../data/company/*.json', { eager: true, import: 'default' });
export const companyOf = (symbol: string): Company | undefined => {
  const c = files[`../data/company/${symbol}.json`];
  return c?.source ? c : undefined;
};

/** Share of the net offer by investor type under SEBI ICDR rules 6(1) and 6(2) (mainboard). */
export const QUOTA = { '6(1)': { qib: 50, nii: 15, retail: 35 }, '6(2)': { qib: 75, nii: 15, retail: 10 } } as const;

/** Everything the page shows that comes from arithmetic, not from the document. */
export function derived(c: Company, x: Pick<IpoDetail, 'price_max' | 'issue_size_shares' | 'min_bid_quantity' | 'lot_size' | 'allotment_date' | 'expected_allotment_date'>) {
  const fy = c.financials?.filter((f) => f.months === 12).sort((a, b) => b.period.localeCompare(a.period))[0];
  const pe = fy?.eps != null && fy.eps > 0 && x.price_max ? Math.round((x.price_max / fy.eps) * 10) / 10 : null;
  const quota = c.regulation ? QUOTA[c.regulation.rule] : null;
  const bid = x.min_bid_quantity ?? x.lot_size;
  // Retail portion shared out one minimum bid each: the most applicants who can get shares.
  const retailApplicants = quota && x.issue_size_shares && bid ? Math.floor((x.issue_size_shares * quota.retail) / 100 / bid) : null;
  // Anchors take up to 60% of the QIB portion; half their shares are locked for 30 days after allotment, the rest for 90.
  const allot = x.allotment_date ?? x.expected_allotment_date;
  const anchorCrore = quota && x.issue_size_shares && x.price_max ? Math.round((x.issue_size_shares * quota.qib * 0.6 * x.price_max) / 100 / 1e7) : null;
  const lockIn = quota && allot ? { half: addDaysIso(allot, 30), rest: addDaysIso(allot, 90) } : null;
  return { fy, pe, quota, retailApplicants, anchorCrore, lockIn };
}
