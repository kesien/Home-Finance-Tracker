// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import TaxPage from './TaxPage.jsx';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

const row = (month, status, amount, szja, contrib) => ({ month, status, actual: amount, amount, cumRevenue: 0, szja, contrib, setAside: szja + contrib });
const tax = (nav = {}, over = {}) => ({
  year: 2026, avgN: 3, monthsUsed: 3, average: 400000,
  settings: { taxCostRate: 45, taxSzjaRate: 15, taxTbRate: 18.5, taxSzochoRate: 13, taxExemptIncome: 1936800 },
  rows: Array.from({ length: 12 }, (_, i) => (i < 3 ? row(i + 1, 'actual', 300000, 0, 0) : i === 3 ? row(4, 'open', 400000, 12000, 30000) : row(i + 1, 'projected', 400000, 5000, 20000))),
  quarters: [1, 2, 3, 4].map((q) => ({ quarter: q, revenue: 900000, szja: 1000, tb: 100, szocho: 50, contrib: 150, setAside: 1150, projected: q > 1, deadline: q === 4 ? { year: 2027, month: 1, day: 12 } : { year: 2026, month: q * 3 + 1, day: 12 } })),
  totals: { revenue: 4500000, actualRevenue: 900000, income: 2475000, taxable: 538200, szja: 80730, tb: 99567, szocho: 69966, tax: 250263, evenMonthly: 20855, exemptLeft: 0, exemptRevenue: 3521455 },
  nav: { configured: true, lastSyncAt: '2026-04-15T08:00:00.000Z', lastError: null, invoiceCount: 12, ...nav },
  ...over,
});

function mockApi(handler = () => null, data = tax()) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    calls.push([url, opts.method ?? 'GET', opts.body]);
    return handler(url, opts) ?? (url.startsWith('/api/tax?') ? json(data) : json({}));
  }));
  return calls;
}

describe('TaxPage', () => {
  it('kirajzolja az összesítőket, a negyedéveket és a hónapokat; a nyitott hónapra kiemeli a félretenni valót', async () => {
    mockApi();
    render(<TaxPage />);
    const bar = await screen.findByTestId('setaside');
    expect(bar.textContent).toContain('42.000,-'); // 12 000 szja + 30 000 járulék
    expect(bar.textContent).toContain('2026. április');
    expect(screen.getByText('250.263,-')).toBeTruthy();
    expect(screen.getByText('1. negyedév', { selector: 'th' })).toBeTruthy();
    expect(screen.getByText('2. negyedév (becsült)', { selector: 'th' })).toBeTruthy();
    expect(screen.getByText('2027. január 12.')).toBeTruthy();
    expect(screen.getByText('2026. április (folyamatban)', { selector: 'th' })).toBeTruthy();
    expect(screen.getByText('2026. május (becsült)', { selector: 'th' })).toBeTruthy();
  });

  it('NAV-kapcsolat nélkül útmutatót mutat, szinkron gomb nélkül', async () => {
    mockApi(() => null, tax({ configured: false, lastSyncAt: null, invoiceCount: 0 }));
    render(<TaxPage />);
    expect((await screen.findByText(/A kapcsolat nincs beállítva/)).textContent).toContain('NAV_SIGN_KEY');
    expect(screen.queryByText('Szinkronizálás most')).toBeNull();
  });

  it('szinkron: sikeres futás üzenete; hiba esetén riasztás', async () => {
    let fail = false;
    const calls = mockApi((url) => (url === '/api/tax/sync' ? (fail ? json({ error: 'NAV hiba (INVALID_SECURITY_USER): Hibás jelszó' }, 502) : json({ fetched: 7 })) : null));
    render(<TaxPage />);
    fireEvent.click(await screen.findByText('Szinkronizálás most'));
    expect(await screen.findByText(/7 számla frissítve/)).toBeTruthy();
    expect(calls.filter(([u]) => u === '/api/tax/sync')).toHaveLength(1);
    fail = true;
    fireEvent.click(screen.getByText('Szinkronizálás most'));
    expect((await screen.findByRole('alert')).textContent).toContain('Hibás jelszó');
  });

  it('az utolsó szinkron hibáját megjeleníti', async () => {
    mockApi(() => null, tax({ lastError: 'A NAV nem érhető el: időtúllépés' }));
    render(<TaxPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('időtúllépés');
  });

  it('az évváltó a megfelelő évet kéri le; betöltés közben nem a régi év adata látszik az új cím alatt', async () => {
    const y = new Date().getFullYear();
    let release;
    const gate = new Promise((r) => { release = r; });
    const calls = mockApi((url) => (url === `/api/tax?year=${y - 1}` ? gate.then(() => json({ ...tax(), year: y - 1 })) : null));
    render(<TaxPage />);
    await screen.findByTestId('setaside');
    fireEvent.click(screen.getByLabelText('Előző év'));
    await waitFor(() => expect(calls.some(([u]) => u === `/api/tax?year=${y - 1}`)).toBe(true));
    expect(screen.getByText('Betöltés…')).toBeTruthy();
    expect(screen.queryByTestId('setaside')).toBeNull(); // a régi év összesítői eltűntek
    expect(screen.getByText(`Adóbecslés – ${y - 1}`)).toBeTruthy();
    release();
    expect((await screen.findAllByText(/nem évhez kötöttek/)).length).toBe(1); // más év: figyelmeztetés a kulcsokról
  });

  it('évváltás közbeni betöltési hiba látszik (nem nyelődik el), és a lassú régi válasz nem írja felül az új évet', async () => {
    const y = new Date().getFullYear();
    let releaseOld;
    const slowOld = new Promise((r) => { releaseOld = r; });
    let first = true;
    mockApi((url) => {
      if (!url.startsWith('/api/tax?')) return null;
      if (url === `/api/tax?year=${y}` && first) { first = false; return json(tax()); }
      if (url === `/api/tax?year=${y}`) return slowOld.then(() => json(tax()));
      return json({ error: 'Szerverhiba' }, 500);
    });
    render(<TaxPage />);
    await screen.findByTestId('setaside');
    fireEvent.click(screen.getByLabelText('Előző év')); // y-1 → 500
    expect((await screen.findByRole('alert')).textContent).toContain('Szerverhiba');
    fireEvent.click(screen.getByLabelText('Következő év')); // vissza y-ra, a válasz lassú
    fireEvent.click(screen.getByLabelText('Előző év')); // és megint y-1, miközben a y-os kérés függ
    releaseOld(); // a közben megérkező y-os válasz már elavult
    await waitFor(() => expect(screen.getByText(`Adóbecslés – ${y - 1}`)).toBeTruthy());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('setaside')).toBeNull();
  });

  it('a mentetlen űrlapot a háttérbeli újratöltés (szinkron) nem írja felül', async () => {
    mockApi((url) => (url === '/api/tax/sync' ? json({ fetched: 1 }) : null));
    render(<TaxPage />);
    fireEvent.click(await screen.findByText('Kulcsok és adómentes sáv'));
    fireEvent.change(screen.getByLabelText('Szocho (%)'), { target: { value: '12' } });
    fireEvent.click(screen.getByText('Szinkronizálás most'));
    await screen.findByText(/1 számla frissítve/);
    expect(screen.getByLabelText('Szocho (%)').value).toBe('12');
  });

  it('negatív félretenni való esetén nem ír negatív összeget a sávba', async () => {
    const d = tax();
    d.rows[3] = { ...d.rows[3], szja: -50000, contrib: -1000, setAside: -51000 };
    mockApi(() => null, d);
    render(<TaxPage />);
    const bar = await screen.findByTestId('setaside');
    expect(bar.textContent).toContain('nem kell félretenni');
    expect(bar.textContent).toContain('túlfizetést');
    expect(bar.textContent).not.toContain('-51.000');
  });

  it('beállítások: érvénytelen értéket nem küld, az érvényeset (tizedesvesszővel is) igen', async () => {
    const calls = mockApi();
    render(<TaxPage />);
    fireEvent.click(await screen.findByText('Kulcsok és adómentes sáv'));
    const tb = screen.getByLabelText('Tb-járulék (%)');
    expect(tb.value).toBe('18,5');
    fireEvent.change(tb, { target: { value: '180' } });
    fireEvent.click(screen.getByText('Mentés'));
    expect((await screen.findByRole('alert')).textContent).toContain('0 és 100');
    expect(calls.some(([, m]) => m === 'PUT')).toBe(false);
    fireEvent.change(tb, { target: { value: '18,5' } });
    fireEvent.change(screen.getByLabelText('Költséghányad (%)'), { target: { value: '50' } });
    const exempt = screen.getByLabelText(/Adómentes jövedelemhatár/);
    fireEvent.change(exempt, { target: { value: '1936800.5' } }); // tizedes: nem szabad 19368005-nek érteni
    fireEvent.click(screen.getByText('Mentés'));
    expect((await screen.findByRole('alert')).textContent).toContain('nemnegatív egész');
    expect(calls.some(([, m]) => m === 'PUT')).toBe(false);
    fireEvent.change(exempt, { target: { value: '2.000.000' } });
    fireEvent.click(screen.getByText('Mentés'));
    await waitFor(() => expect(JSON.parse(calls.find(([, m]) => m === 'PUT')[2])).toEqual({ taxCostRate: 50, taxSzjaRate: 15, taxTbRate: 18.5, taxSzochoRate: 13, taxExemptIncome: 2000000 }));
  });

  it('betöltési hibát mutat', async () => {
    mockApi((url) => (url.startsWith('/api/tax?') ? json({ error: 'Szerverhiba' }, 500) : null));
    render(<TaxPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('Szerverhiba');
  });
});
