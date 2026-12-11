// Átalányadó-becslés – tiszta logika (nincs DB- vagy hálózati hozzáférés), egységtesztekkel lefedve.
//
// Modell (tájékoztató becslés, NEM bevallás; a könyvelő számától eltérhet):
//   jövedelem        = éves bevétel × (1 − költséghányad)
//   adóköteles rész  = max(0, jövedelem − adómentes jövedelemhatár)   (az adómentes sáv az szja-ra, tb-re és szochóra is vonatkozik)
//   szja / tb / szocho = adóköteles rész × a megfelelő kulcs
// Ütemezés (ahogy a könyvelő is csinálja):
//   - szja: év közben havonta, az éves kumulált teher változása szerint
//   - járulék (tb + szocho): negyedévente számolódik, a negyedév összegét háromfelé osztjuk, minden hónapra ugyanannyi
// A bevétel hónapja a számla kiállításának hónapja, az összeg a nettó (ÁFA nélküli) összeg.

export const TAX_DEFAULTS = {
  taxCostRate: 45, // % – 2026-tól 45% (előtte 40%, 2027-től 50%)
  taxSzjaRate: 15, // %
  taxTbRate: 18.5, // %
  taxSzochoRate: 13, // %
  taxExemptIncome: 1936800, // Ft – 2026: az éves minimálbér fele; ennyi jövedelemig nincs szja, tb és szocho
};

const round = (n) => Math.round(n);

export const TAX_KEYS = Object.keys(TAX_DEFAULTS);
export const PERCENT_KEYS = ['taxCostRate', 'taxSzjaRate', 'taxTbRate', 'taxSzochoRate'];
/** 0–100 közötti szám, legfeljebb 2 tizedessel (a lebegőpontos hibát tűri: 0,29 és 1,15 is érvényes). */
export const isPercent = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-9;
export const isHuf = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e12;
/** Az adó-beállítások ellenőrzése; a hibás mezők nevét adja vissza (üres tömb = rendben). */
export function invalidTaxKeys(s) {
  return [...PERCENT_KEYS.filter((k) => !isPercent(s[k])), ...(isHuf(s.taxExemptIncome) ? [] : ['taxExemptIncome'])];
}

/** A negyedévhez tartozó járulék-bevallás határideje: a negyedévet követő hónap 12. napja körül (a pontos nap évente eltérhet). */
export function quarterDeadline(year, quarter) {
  return quarter === 4 ? { year: year + 1, month: 1, day: 12 } : { year, month: quarter * 3 + 1, day: 12 };
}

/**
 * Az átlagos havi bevétel: az aktuális hónap ELŐTTI utolsó `avgMonths` lezárt hónapból, az első számlás hónaptól kezdve
 * (a köztes, számla nélküli hónapok 0-nak számítanak – az is valós adat). Ha még nincs lezárt hónap, de az aktuális hónapban
 * van bevétel, az az átlag.
 * @param history [{year, month, amount}] hónaponkénti bevétel (csak a számlás hónapok kellenek)
 */
export function averageRevenue({ history, now, avgMonths }) {
  const nowIdx = now.year * 12 + now.month - 1;
  const byIdx = new Map(history.map((h) => [h.year * 12 + h.month - 1, h.amount]));
  const past = [...byIdx.keys()].filter((i) => i < nowIdx);
  if (!past.length) return { average: byIdx.get(nowIdx) ?? 0, monthsUsed: 0 };
  const from = Math.max(Math.min(...past), nowIdx - Math.max(1, avgMonths));
  let total = 0;
  for (let i = from; i < nowIdx; i++) total += byIdx.get(i) ?? 0;
  const monthsUsed = nowIdx - from;
  return { average: round(total / monthsUsed), monthsUsed };
}

/**
 * Éves becslés.
 * @param year      az adóév
 * @param amounts   {1..12: Ft} – az adott év havi (nettó) bevétele a kiállított számlákból; hiányzó hónap = 0
 * @param settings  TAX_DEFAULTS alakú beállítások
 * @param now       {year, month} – a naptári aktuális hónap. Előtte „tény”, maga a hónap „nyitott”, utána vetített.
 * @param avgMonths hány lezárt hónap átlagából vetítünk
 * @param history   [{year, month, amount}] minden ismert havi bevétel (az átlaghoz)
 */
export function estimateYear({ year, amounts, settings, now, avgMonths, history = [] }) {
  const s = { ...TAX_DEFAULTS, ...settings };
  const { average, monthsUsed } = averageRevenue({ history, now, avgMonths });
  const nowIdx = now.year * 12 + now.month - 1;

  // 1) havi bevétel: lezárt hónap = tény; a nyitott (aktuális) hónap még nem teljes, ezért max(eddigi, átlag); a jövő = átlag
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const idx = year * 12 + m - 1;
    const actual = amounts[m] ?? 0;
    const status = idx < nowIdx ? 'actual' : idx === nowIdx ? 'open' : 'projected';
    const amount = status === 'actual' ? actual : status === 'open' ? Math.max(actual, average) : average;
    months.push({ month: m, status, actual, amount });
  }

  // 2) kumulált jövedelem → adóköteles rész → kumulált adók
  let cumRevenue = 0;
  let prevSzja = 0;
  const rows = months.map((r) => {
    cumRevenue += r.amount;
    // negatív kumulált bevétel (több stornó, mint számla) esetén sincs negatív jövedelem
    const income = Math.max(0, cumRevenue * (1 - s.taxCostRate / 100));
    const taxable = Math.max(0, income - s.taxExemptIncome);
    const cumSzja = round(taxable * (s.taxSzjaRate / 100));
    const row = {
      ...r,
      cumRevenue,
      cumIncome: round(income),
      cumTaxable: round(taxable),
      cumSzja,
      cumTb: round(taxable * (s.taxTbRate / 100)),
      cumSzocho: round(taxable * (s.taxSzochoRate / 100)),
      szja: cumSzja - prevSzja,
    };
    prevSzja = cumSzja;
    return row;
  });

  // 3) járulék negyedévente (a negyedév végi kumulált értékek különbsége), a három hónapra egyenlően elosztva
  const quarters = [1, 2, 3, 4].map((q) => {
    const end = rows[q * 3 - 1];
    const before = q === 1 ? { cumTb: 0, cumSzocho: 0, cumSzja: 0, cumRevenue: 0 } : rows[q * 3 - 4];
    const tb = end.cumTb - before.cumTb;
    const szocho = end.cumSzocho - before.cumSzocho;
    const contrib = tb + szocho;
    const part = rows.slice(q * 3 - 3, q * 3);
    const each = round(contrib / 3);
    part.forEach((r, i) => { r.contrib = i < 2 ? each : contrib - 2 * each; });
    return {
      quarter: q,
      revenue: end.cumRevenue - before.cumRevenue,
      szja: end.cumSzja - before.cumSzja,
      tb,
      szocho,
      contrib,
      setAside: contrib + (end.cumSzja - before.cumSzja),
      projected: part.some((r) => r.status !== 'actual'),
      deadline: quarterDeadline(year, q),
    };
  });
  for (const r of rows) r.setAside = r.szja + r.contrib;

  const last = rows[11];
  const tax = last.cumSzja + last.cumTb + last.cumSzocho;
  return {
    year,
    settings: s,
    average,
    monthsUsed,
    rows,
    quarters,
    totals: {
      revenue: last.cumRevenue, // az egész évre (tény + becslés)
      actualRevenue: rows.filter((r) => r.status === 'actual').reduce((a, r) => a + r.actual, 0),
      income: last.cumIncome,
      taxable: last.cumTaxable,
      szja: last.cumSzja,
      tb: last.cumTb,
      szocho: last.cumSzocho,
      tax,
      evenMonthly: round(tax / 12), // ha az éves terhet egyenletesen osztanád szét (tájékoztató)
      exemptLeft: Math.max(0, round(s.taxExemptIncome - last.cumIncome)),
      // ekkora éves bevételig nincs adó (a költséghányadból visszaszámolva)
      exemptRevenue: s.taxCostRate < 100 ? round(s.taxExemptIncome / (1 - s.taxCostRate / 100)) : null,
    },
  };
}
