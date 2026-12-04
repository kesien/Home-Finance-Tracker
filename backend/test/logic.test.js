import { describe, it, expect } from 'vitest';
import { isCounted, summarize, averageLastN, itemsToCopy, nextMonth } from '../src/logic.js';

const monthly = (o = {}) => ({ id: 1, type: 'monthly', amount: 1000, category_id: 1, paid: 0, ...o });
const yearly = (o = {}) => ({ id: 2, type: 'yearly', amount: 120000, category_id: 1, paid: 0, due_year: 2027, due_month: 12, ...o });

describe('isCounted', () => {
  it('éves tétel csak az esedékes hónapban számít, teljes összeggel', () => {
    expect(isCounted(yearly(), 2027, 12)).toBe(true);
    expect(isCounted(yearly(), 2027, 11)).toBe(false);
    expect(isCounted(yearly(), 2028, 12)).toBe(false);
  });
  it('lejárat nélküli havi tétel mindig számít', () => {
    expect(isCounted(monthly(), 2040, 1)).toBe(true);
  });
  it('havi tétel a lejárati hónapig (azt is beleértve) számít', () => {
    const m = monthly({ end_year: 2026, end_month: 12 });
    expect(isCounted(m, 2026, 12)).toBe(true);
    expect(isCounted(m, 2027, 1)).toBe(false);
  });
});

describe('summarize', () => {
  const incomes = [
    { id: 1, amount: 800000, type: 'fixed' },
    { id: 2, amount: 50000, type: 'variable' },
  ];
  it('az egyéb költségek a kiadás és a fennmaradó részei, de nem a kategóriáké és nem a hátralévőé', () => {
    const s = summarize({ incomes, expenses: [monthly({ id: 1, amount: 100000, category_id: 3 })], year: 2026, month: 11, otherCosts: 25000 });
    expect(s).toMatchObject({ otherCosts: 25000, totalExpense: 125000, remaining: 725000, unpaid: 100000, categoryTotals: { 3: 100000 } });
  });
  it('összegez, az éves tételt csak esedékességkor számolja, nincs dupla számlálás', () => {
    const expenses = [monthly({ id: 1, amount: 100000, category_id: 3, paid: 1 }), monthly({ id: 3, amount: 20000, category_id: 3 }), yearly({ id: 2, due_year: 2026, due_month: 11, category_id: 4 })];
    const s = summarize({ incomes, expenses, year: 2026, month: 11 });
    expect(s.totalIncome).toBe(850000);
    expect(s.totalExpense).toBe(240000);
    expect(s.remaining).toBe(610000);
    expect(s.unpaid).toBe(140000);
    expect(s.categoryTotals).toEqual({ 3: 120000, 4: 120000 });
    const other = summarize({ incomes, expenses, year: 2026, month: 10 });
    expect(other.totalExpense).toBe(120000);
  });
});

describe('averageLastN', () => {
  const h = [
    { year: 2026, month: 8, value: 100 }, { year: 2026, month: 9, value: 200 },
    { year: 2026, month: 10, value: 300 }, { year: 2026, month: 11, value: 400 },
  ];
  it('az utolsó N hónap átlaga', () => {
    expect(averageLastN(h, 2026, 11, 3)).toEqual({ average: 300, monthsUsed: 3 });
    expect(averageLastN(h, 2026, 11, 1)).toEqual({ average: 400, monthsUsed: 1 });
  });
  it('kevesebb hónapnál az összes elérhető számít', () => {
    expect(averageLastN(h, 2026, 11, 10)).toEqual({ average: 250, monthsUsed: 4 });
  });
  it('a későbbi hónapokat figyelmen kívül hagyja', () => {
    expect(averageLastN(h, 2026, 9, 3)).toEqual({ average: 150, monthsUsed: 2 });
  });
  it('üres történetnél 0', () => {
    expect(averageLastN([], 2026, 11, 3)).toEqual({ average: 0, monthsUsed: 0 });
  });
});

describe('itemsToCopy', () => {
  const incomes = [{ id: 1, type: 'fixed' }, { id: 2, type: 'variable' }];
  it('csak a fix bevételek másolódnak', () => {
    expect(itemsToCopy({ incomes, expenses: [] }, 2026, 12).incomes.map((i) => i.id)).toEqual([1]);
  });
  it('a lejárt havi tétel nem másolódik, a lejárattal együtt a többi igen, paid törlődik', () => {
    const expenses = [
      monthly({ id: 1, paid: 1 }),
      monthly({ id: 2, end_year: 2026, end_month: 11 }),
      monthly({ id: 3, end_year: 2026, end_month: 12 }),
    ];
    const r = itemsToCopy({ incomes: [], expenses }, 2026, 12).expenses;
    expect(r.map((e) => e.id)).toEqual([1, 3]);
    expect(r.every((e) => e.paid === 0)).toBe(true);
    expect(r[1].end_month).toBe(12);
  });
  it('az éves tétel csak akkor másolódik, ha még nem múlt el az esedékessége', () => {
    const expenses = [yearly({ id: 1, due_year: 2026, due_month: 11 }), yearly({ id: 2, due_year: 2027, due_month: 3 })];
    expect(itemsToCopy({ incomes: [], expenses }, 2026, 12).expenses.map((e) => e.id)).toEqual([2]);
  });
});

describe('nextMonth', () => {
  it('évfordulón átlép', () => {
    expect(nextMonth(2026, 12)).toEqual({ year: 2027, month: 1 });
    expect(nextMonth(2026, 5)).toEqual({ year: 2026, month: 6 });
  });
});

import { forecast } from '../src/logic.js';

describe('forecast', () => {
  const base = { year: 2026, month: 11, startBalance: 1000, avgVariableIncome: 50, threshold: 0 };
  const incomes = [{ type: 'fixed', amount: 800 }, { type: 'variable', amount: 999 }];

  it('minden jövő hónapban levonja az egyéb költségek átlagát', () => {
    const r = forecast({ ...base, incomes: [], avgVariableIncome: 0, avgOtherCosts: 700, expenses: [] });
    expect(r.avgOtherCosts).toBe(700);
    expect(r.rows[0]).toMatchObject({ expense: 700, change: -700, balance: 300 });
  });

  it('12 hónap, a változó bevételnek csak az átlaga számít, a kezdőegyenleg után indul', () => {
    const r = forecast({ ...base, incomes, expenses: [monthly({ amount: 300 })] });
    expect(r.rows).toHaveLength(12);
    expect(r.rows[0]).toMatchObject({ year: 2026, month: 12, income: 850, expense: 300, balance: 1550 });
    expect(r.rows[11]).toMatchObject({ year: 2027, month: 11, balance: 1000 + 12 * 550 });
  });

  it('lejárt havi tétel kiesik (a lejárati hónapot beleértve még fizetendő), a lejárat nélküli marad', () => {
    const expenses = [
      monthly({ id: 1, amount: 100, end_year: 2027, end_month: 2 }),
      monthly({ id: 2, amount: 10 }),
    ];
    const r = forecast({ ...base, incomes: [], avgVariableIncome: 0, expenses });
    expect(r.rows.map((x) => x.expense)).toEqual([110, 110, 110, 10, 10, 10, 10, 10, 10, 10, 10, 10]); // dec, jan, feb | márc…
  });

  it('az éves tétel csak az esedékes hónapban, egyszer, teljes összeggel', () => {
    const r = forecast({ ...base, incomes: [], avgVariableIncome: 0, expenses: [yearly({ amount: 120, due_year: 2027, due_month: 3 })] });
    expect(r.rows.map((x) => x.expense)).toEqual([0, 0, 0, 120, 0, 0, 0, 0, 0, 0, 0, 0]); // dec, jan, feb, MÁRC
  });

  it('a már elmúlt (vagy aktuális hónapi) éves tétel nem kerül az előrejelzésbe', () => {
    const r = forecast({ ...base, incomes: [], avgVariableIncome: 0, expenses: [yearly({ due_year: 2026, due_month: 11 }), yearly({ id: 3, due_year: 2026, due_month: 6 })] });
    expect(r.rows.every((x) => x.expense === 0)).toBe(true);
  });

  it('küszöb alá eséskor jelzi az első hónapot', () => {
    const r = forecast({ ...base, startBalance: 100, incomes: [{ type: 'fixed', amount: 100 }], avgVariableIncome: 0, expenses: [monthly({ amount: 150 })], threshold: 0 });
    expect(r.firstBelow).toEqual({ year: 2027, month: 2 }); // dec: 50, jan: 0 (nem < 0), feb: -50
    expect(r.rows[2].belowThreshold).toBe(true);
    expect(r.rows[1].belowThreshold).toBe(false); // pontosan a küszöbön még nincs alatta
  });

  it('a küszöb állítható; 0 alatti egyenleg nélkül sincs figyelmeztetés', () => {
    const ok = forecast({ ...base, incomes, expenses: [] });
    expect(ok.firstBelow).toBeNull();
    const high = forecast({ ...base, incomes, expenses: [], threshold: 1e6 });
    expect(high.firstBelow).toEqual({ year: 2026, month: 12 });
  });

  it('évhatáron átlép', () => {
    expect(forecast({ ...base, incomes: [], expenses: [] }).rows[1]).toMatchObject({ year: 2027, month: 1 });
  });
});

describe('negyedéves tétel', () => {
  const q = (o = {}) => ({ id: 9, type: 'quarterly', amount: 30000, category_id: 1, paid: 0, due_year: 2026, due_month: 12, ...o });

  it('az első esedékességtől 3 havonta számít, teljes összeggel, előtte nem', () => {
    const counted = [[2026, 9, false], [2026, 11, false], [2026, 12, true], [2027, 1, false], [2027, 2, false], [2027, 3, true], [2027, 6, true], [2027, 9, true], [2027, 12, true], [2028, 3, true]];
    for (const [y, m, expected] of counted) expect(isCounted(q(), y, m), `${y}.${m}`).toBe(expected);
  });

  it('évhatáron átnyúló ciklus (nov → feb → máj → aug)', () => {
    const e = q({ due_year: 2026, due_month: 11 });
    expect([[2027, 2], [2027, 5], [2027, 8], [2027, 11]].every(([y, m]) => isCounted(e, y, m))).toBe(true);
    expect(isCounted(e, 2027, 1)).toBe(false);
  });

  it('a lejáratig (azt beleértve) számít', () => {
    const e = q({ end_year: 2027, end_month: 6 });
    expect(isCounted(e, 2027, 6)).toBe(true);
    expect(isCounted(e, 2027, 9)).toBe(false);
  });

  it('az összesítésben egyszer számít, az esedékes hónapban', () => {
    const s1 = summarize({ incomes: [], expenses: [q()], year: 2027, month: 3 });
    expect(s1.totalExpense).toBe(30000);
    expect(summarize({ incomes: [], expenses: [q()], year: 2027, month: 2 }).totalExpense).toBe(0);
  });

  it('új hónapba másolódik (a ciklus miatt), kivéve ha a lejárat elmúlt; a paid törlődik', () => {
    const keep = q({ id: 1, paid: 1 });
    const expired = q({ id: 2, end_year: 2026, end_month: 11 });
    const r = itemsToCopy({ incomes: [], expenses: [keep, expired] }, 2026, 12).expenses;
    expect(r.map((e) => e.id)).toEqual([1]);
    expect(r[0].paid).toBe(0);
    expect([r[0].due_year, r[0].due_month]).toEqual([2026, 12]);
  });

  it('az előrejelzésben a 12 hónapba pontosan 4 alkalom esik (egyszer sem dupla)', () => {
    const r = forecast({ incomes: [], expenses: [q({ due_year: 2026, due_month: 12 })], startBalance: 0, avgVariableIncome: 0, year: 2026, month: 11 });
    expect(r.rows.map((x) => x.expense)).toEqual([30000, 0, 0, 30000, 0, 0, 30000, 0, 0, 30000, 0, 0]);
  });

  it('az előrejelzésben a lejárat után nem szerepel', () => {
    const r = forecast({ incomes: [], expenses: [q({ end_year: 2027, end_month: 3 })], startBalance: 0, avgVariableIncome: 0, year: 2026, month: 11 });
    expect(r.rows.filter((x) => x.expense > 0).map((x) => [x.year, x.month])).toEqual([[2026, 12], [2027, 3]]);
  });
});
