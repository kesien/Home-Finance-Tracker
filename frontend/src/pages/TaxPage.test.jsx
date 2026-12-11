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

  it('az évváltó a megfelelő évet kéri le', async () => {
    const calls = mockApi();
    render(<TaxPage />);
    await screen.findByTestId('setaside');
    const y = new Date().getFullYear();
    fireEvent.click(screen.getByLabelText('Előző év'));
    await waitFor(() => expect(calls.some(([u]) => u === `/api/tax?year=${y - 1}`)).toBe(true));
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
    fireEvent.change(screen.getByLabelText(/Adómentes jövedelemhatár/), { target: { value: '2.000.000' } });
    fireEvent.click(screen.getByText('Mentés'));
    await waitFor(() => expect(JSON.parse(calls.find(([, m]) => m === 'PUT')[2])).toEqual({ taxCostRate: 50, taxSzjaRate: 15, taxTbRate: 18.5, taxSzochoRate: 13, taxExemptIncome: 2000000 }));
  });

  it('betöltési hibát mutat', async () => {
    mockApi((url) => (url.startsWith('/api/tax?') ? json({ error: 'Szerverhiba' }, 500) : null));
    render(<TaxPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('Szerverhiba');
  });
});
