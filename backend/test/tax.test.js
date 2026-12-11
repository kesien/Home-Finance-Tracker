import { describe, it, expect } from 'vitest';
import { estimateYear, averageRevenue, quarterDeadline, TAX_DEFAULTS, isPercent, invalidTaxKeys } from '../src/tax.js';

const S40 = { taxCostRate: 40, taxSzjaRate: 15, taxTbRate: 18.5, taxSzochoRate: 13, taxExemptIncome: 0 };
const PAST = { year: 2026, month: 1 }; // „most” – a 2025-ös év minden hónapja lezárt

describe('estimateYear', () => {
  it('költséghányad, szja, tb, szocho: 1 000 000 Ft bevétel, 40% költség → 600 000 jövedelem', () => {
    const r = estimateYear({ year: 2025, amounts: { 1: 1000000 }, settings: S40, now: PAST, avgMonths: 3 });
    expect(r.rows[0]).toMatchObject({ cumIncome: 600000, cumSzja: 90000, cumTb: 111000, cumSzocho: 78000, szja: 90000 });
    expect(r.totals).toMatchObject({ szja: 90000, tb: 111000, szocho: 78000, tax: 279000 });
    // járulék: a negyedév 189 000 Ft-ját háromfelé osztjuk, szja az első hónapban jön be
    expect(r.rows.slice(0, 3).map((x) => x.contrib)).toEqual([63000, 63000, 63000]);
    expect(r.rows[0].setAside).toBe(90000 + 63000);
    expect(r.rows[1].setAside).toBe(63000);
  });

  it('az adómentes jövedelemsáv mindhárom tételre vonatkozik; csak a többlet adózik', () => {
    const s = { ...TAX_DEFAULTS }; // 45% költség, 1 936 800 Ft adómentes jövedelem
    const r = estimateYear({ year: 2025, amounts: { 1: 3000000, 2: 1000000 }, settings: s, now: PAST, avgMonths: 3 });
    expect(r.rows[0]).toMatchObject({ cumIncome: 1650000, cumTaxable: 0, szja: 0, contrib: 27636 }); // a negyedévi járulék az 1. hónapra is szétosztódik
    expect(r.rows[1]).toMatchObject({ cumIncome: 2200000, cumTaxable: 263200, cumSzja: 39480, cumTb: 48692, cumSzocho: 34216, szja: 39480 });
    expect(r.quarters[0]).toMatchObject({ szja: 39480, contrib: 82908, setAside: 39480 + 82908 });
    expect(r.totals.exemptLeft).toBe(0);
    expect(r.totals.exemptRevenue).toBe(3521455); // 1 936 800 / 0,55
  });

  it('az adómentes sávon belül minden teher 0', () => {
    const r = estimateYear({ year: 2025, amounts: { 1: 1000000 }, settings: TAX_DEFAULTS, now: PAST, avgMonths: 3 });
    expect(r.totals.tax).toBe(0);
    expect(r.rows.every((x) => x.setAside === 0)).toBe(true);
    expect(r.totals.exemptLeft).toBe(1936800 - 550000);
  });

  it('lezárt hónap = tény; az aktuális (nyitott) hónap max(eddigi, átlag); a jövő az átlag', () => {
    const amounts = { 1: 100000, 2: 200000, 3: 300000, 4: 50000 };
    const history = [1, 2, 3, 4].map((m) => ({ year: 2026, month: m, amount: amounts[m] }));
    const r = estimateYear({ year: 2026, amounts, settings: S40, now: { year: 2026, month: 4 }, avgMonths: 2, history });
    expect(r.average).toBe(250000); // február, március
    expect(r.rows.map((x) => x.status)).toEqual(['actual', 'actual', 'actual', 'open', ...Array(8).fill('projected')]);
    expect(r.rows[3]).toMatchObject({ actual: 50000, amount: 250000 }); // még nincs lezárva → az átlag
    expect(r.rows[11].amount).toBe(250000);
    expect(r.totals.revenue).toBe(600000 + 9 * 250000);
    expect(r.totals.actualRevenue).toBe(600000); // csak a lezárt hónapok
  });

  it('ha az aktuális hónap már több az átlagnál, az eddigi összeg számít', () => {
    const r = estimateYear({ year: 2026, amounts: { 3: 900000 }, settings: S40, now: { year: 2026, month: 3 }, avgMonths: 3, history: [{ year: 2026, month: 1, amount: 100000 }, { year: 2026, month: 3, amount: 900000 }] });
    expect(r.rows[2]).toMatchObject({ status: 'open', amount: 900000 });
  });

  it('jövő évre minden hónap vetített, múlt évre egyik sem; a negyedévek összege = az éves teher', () => {
    const history = [{ year: 2026, month: 1, amount: 400000 }, { year: 2026, month: 2, amount: 600000 }];
    const next = estimateYear({ year: 2027, amounts: {}, settings: S40, now: { year: 2026, month: 3 }, avgMonths: 2, history });
    expect(next.rows.every((x) => x.status === 'projected')).toBe(true);
    expect(next.quarters.reduce((a, q) => a + q.setAside, 0)).toBe(next.rows.reduce((a, x) => a + x.setAside, 0));
    expect(next.quarters.reduce((a, q) => a + q.szja + q.contrib, 0)).toBe(next.totals.tax);
    expect(next.quarters.every((q) => q.projected)).toBe(true);
    const old = estimateYear({ year: 2025, amounts: { 5: 1 }, settings: S40, now: { year: 2026, month: 3 }, avgMonths: 2, history });
    expect(old.rows.every((x) => x.status === 'actual')).toBe(true);
  });

  it('a negyedéves járulék a három hónapra egyenlően, a kerekítési maradék az utolsóra kerül', () => {
    const r = estimateYear({ year: 2025, amounts: { 1: 1000001 }, settings: S40, now: PAST, avgMonths: 3 });
    const q = r.quarters[0];
    const part = r.rows.slice(0, 3).map((x) => x.contrib);
    expect(part[0]).toBe(part[1]);
    expect(part.reduce((a, b) => a + b, 0)).toBe(q.contrib);
  });

  it('adat nélkül minden nulla, nincs osztás nullával; 100% költséghányadnál nincs bevételi határ', () => {
    const r = estimateYear({ year: 2026, amounts: {}, settings: TAX_DEFAULTS, now: { year: 2026, month: 5 }, avgMonths: 3 });
    expect(r.average).toBe(0);
    expect(r.totals).toMatchObject({ revenue: 0, tax: 0, evenMonthly: 0 });
    expect(estimateYear({ year: 2026, amounts: {}, settings: { ...TAX_DEFAULTS, taxCostRate: 100 }, now: { year: 2026, month: 5 }, avgMonths: 3 }).totals.exemptRevenue).toBeNull();
  });
});

describe('averageRevenue', () => {
  const now = { year: 2026, month: 4 };
  it('a köztes, számla nélküli hónapok 0-nak számítanak, az első számla előtti hónapok nem', () => {
    expect(averageRevenue({ history: [{ year: 2026, month: 2, amount: 300 }], now, avgMonths: 6 })).toEqual({ average: 150, monthsUsed: 2 }); // február, március
  });
  it('csak az utolsó N lezárt hónap számít', () => {
    const history = [{ year: 2026, month: 1, amount: 1000 }, { year: 2026, month: 2, amount: 10 }, { year: 2026, month: 3, amount: 30 }];
    expect(averageRevenue({ history, now, avgMonths: 2 })).toEqual({ average: 20, monthsUsed: 2 });
  });
  it('ha még nincs lezárt hónap, az aktuális hónap az átlag; adat nélkül 0', () => {
    expect(averageRevenue({ history: [{ year: 2026, month: 4, amount: 500 }], now, avgMonths: 3 })).toEqual({ average: 500, monthsUsed: 0 });
    expect(averageRevenue({ history: [], now, avgMonths: 3 })).toEqual({ average: 0, monthsUsed: 0 });
  });
});

it('negyedéves határidő: a negyedévet követő hónap 12.', () => {
  expect(quarterDeadline(2026, 1)).toEqual({ year: 2026, month: 4, day: 12 });
  expect(quarterDeadline(2026, 3)).toEqual({ year: 2026, month: 10, day: 12 });
  expect(quarterDeadline(2026, 4)).toEqual({ year: 2027, month: 1, day: 12 });
});

describe('százalék- és beállítás-validáció', () => {
  it('a lebegőpontos hibás, de érvényes értékek (0,29; 1,15; 8,2) átmennek, a 3 tizedes és a tartományon kívüliek nem', () => {
    for (const v of [0, 0.29, 0.07, 1.15, 2.3, 4.35, 8.2, 13, 18.5, 33.33, 100]) expect(isPercent(v)).toBe(true);
    for (const v of [-0.01, 100.01, 1.234, NaN, Infinity, '18', null]) expect(isPercent(v)).toBe(false);
  });
  it('invalidTaxKeys a hibás mezők nevét adja', () => {
    expect(invalidTaxKeys(TAX_DEFAULTS)).toEqual([]);
    expect(invalidTaxKeys({ ...TAX_DEFAULTS, taxTbRate: 101, taxExemptIncome: 1.5 })).toEqual(['taxTbRate', 'taxExemptIncome']);
  });
});

describe('stornó miatti szélsőértékek', () => {
  it('negatív kumulált bevételből nem lesz negatív jövedelem, és a teljes adómentes sáv megmarad', () => {
    const r = estimateYear({ year: 2025, amounts: { 1: -500000 }, settings: TAX_DEFAULTS, now: { year: 2026, month: 1 }, avgMonths: 3 });
    expect(r.rows[0]).toMatchObject({ cumIncome: 0, cumTaxable: 0, szja: 0 });
    expect(r.totals.exemptLeft).toBe(1936800);
  });
  it('az éves teher csökkenése (stornó) a kumulált szabály szerint negatív havi tehernek látszik – ez visszaigénylést/túlfizetést jelent', () => {
    const r = estimateYear({ year: 2025, amounts: { 1: 8000000, 2: -6000000 }, settings: TAX_DEFAULTS, now: { year: 2026, month: 1 }, avgMonths: 3 });
    expect(r.rows[0].szja).toBeGreaterThan(0);
    expect(r.rows[1].szja).toBeLessThan(0);
    expect(r.rows.reduce((a, x) => a + x.szja, 0)).toBe(r.totals.szja);
  });
});
