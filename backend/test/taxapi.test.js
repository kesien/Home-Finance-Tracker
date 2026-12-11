import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import Database from 'better-sqlite3';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { MIGRATIONS, migrate } from '../src/schema.js';
import { NavError } from '../src/nav.js';

const NOW = new Date(2026, 3, 15, 10); // 2026. április 15. (helyi idő)

/** Hamis NAV-kliens: az időszak-szeletek szerint adja vissza a megadott számlákat, oldalanként `perPage` darabot. */
function fakeNav(invoices, { perPage = 100, syncFrom = null } = {}) {
  const calls = [];
  return {
    calls,
    config: { baseUrl: 'x', syncFrom },
    queryDigest: vi.fn(async ({ from, to, page = 1 }) => {
      calls.push({ from, to, page });
      const hit = invoices.filter((i) => i.issueDate >= from && i.issueDate <= to);
      const pages = Math.max(1, Math.ceil(hit.length / perPage));
      return { page, pages, items: hit.slice((page - 1) * perPage, page * perPage) };
    }),
  };
}
const inv = (invoiceNumber, issueDate, netHuf, operation = 'CREATE', batchIndex = 0) => ({ invoiceNumber, batchIndex, originalInvoiceNumber: null, operation, issueDate, netHuf, currency: 'HUF', customer: 'Vevő', paymentDate: null });

let db;
const mk = (nav = null, now = NOW) => request(createApp({ db, now: () => now, nav }));
beforeEach(() => { db = openDb(':memory:'); });
afterEach(() => db.close());

describe('/api/tax – becslés', () => {
  it('alapértékek, üres év, nincs NAV-kapcsolat', async () => {
    const r = await mk().get('/api/tax');
    expect(r.status).toBe(200);
    expect(r.body.year).toBe(2026);
    expect(r.body.settings).toEqual({ taxCostRate: 45, taxSzjaRate: 15, taxTbRate: 18.5, taxSzochoRate: 13, taxExemptIncome: 1936800 });
    expect(r.body.rows).toHaveLength(12);
    expect(r.body.totals.tax).toBe(0);
    expect(r.body.nav).toEqual({ configured: false, lastSyncAt: null, lastError: null, invoiceCount: 0 });
  });

  it('a letöltött számlákból havi bevétel lesz kiállítás dátuma szerint; a stornó levonódik', async () => {
    const nav = fakeNav([inv('A-1', '2026-01-05', 3000000), inv('A-2', '2026-02-10', 1000000), inv('A-2S', '2026-02-20', -250000, 'STORNO'), inv('B-1', '2025-12-31', 500000)]);
    const api = mk(nav);
    await api.post('/api/tax/sync');
    const r = (await api.get('/api/tax?year=2026')).body;
    expect(r.rows[0]).toMatchObject({ month: 1, actual: 3000000, status: 'actual' });
    expect(r.rows[1]).toMatchObject({ month: 2, actual: 750000 });
    expect((await api.get('/api/tax?year=2025')).body.rows[11].actual).toBe(500000); // az év határán a kiállítás napja dönt
    expect((await api.get('/api/tax/invoices?year=2026&month=2')).body.map((i) => i.invoiceNumber)).toEqual(['A-2', 'A-2S']);
  });

  it('csoportos módosító okirat: az azonos sorszámú, eltérő batchIndexű sorok mind beleszámítanak', async () => {
    const nav = fakeNav([inv('A-1', '2026-02-01', 1000), inv('M-1', '2026-02-10', -100, 'MODIFY', 1), inv('M-1', '2026-02-10', -200, 'MODIFY', 2)]);
    const api = mk(nav);
    await api.post('/api/tax/sync');
    await api.post('/api/tax/sync'); // idempotens: a második futás nem duplikál, és nem is veszít
    expect((await api.get('/api/tax?year=2026')).body.rows[1].actual).toBe(700);
    expect((await api.get('/api/tax/invoices?year=2026&month=2')).body).toHaveLength(3);
  });

  it('érvénytelen év 400', async () => {
    expect((await mk().get('/api/tax?year=abc')).status).toBe(400);
    expect((await mk().get('/api/tax?year=1900')).status).toBe(400);
    expect((await mk().get('/api/tax/invoices?year=2026&month=13')).status).toBe(400);
  });
});

describe('/api/tax/sync', () => {
  it('NAV-kapcsolat nélkül 409', async () => {
    expect((await mk().post('/api/tax/sync')).status).toBe(409);
  });

  it('első futás: az előző év elejétől 31 napos szeletekben, lapozva; a kész állapot elmentődik', async () => {
    const nav = fakeNav([inv('A-1', '2025-01-02', 100), inv('A-2', '2025-01-03', 200), inv('A-3', '2025-01-04', 300)], { perPage: 2 });
    const r = await mk(nav).post('/api/tax/sync');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ fetched: 3, configured: true, invoiceCount: 3, lastError: null });
    expect(nav.calls[0]).toEqual({ from: '2025-01-01', to: '2025-01-31', page: 1 });
    expect(nav.calls[1]).toEqual({ from: '2025-01-01', to: '2025-01-31', page: 2 }); // a második oldal is lekérdezve
    // a szeletek lefedik az időszakot a mai napig, és egyik sem hosszabb 35 napnál
    const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
    for (const c of nav.calls) expect(days(c.from, c.to)).toBeLessThanOrEqual(30);
    expect(nav.calls.at(-1).to).toBe('2026-04-15');
    const starts = [...new Set(nav.calls.map((c) => c.from))];
    for (let i = 1; i < starts.length; i++) expect(days(nav.calls.find((c) => c.from === starts[i - 1]).to, starts[i])).toBe(1);
  });

  it('NAV_SYNC_FROM az első indulási pont', async () => {
    const nav = fakeNav([], { syncFrom: '2026-03-01' });
    await mk(nav).post('/api/tax/sync');
    expect(nav.calls[0].from).toBe('2026-03-01');
  });

  it('a második futás csak az utolsó szinkron előtti 45 naptól kérdez, és idempotens (felülír, nem duplikál)', async () => {
    const nav = fakeNav([inv('A-1', '2026-04-01', 100)]);
    const api = mk(nav);
    await api.post('/api/tax/sync');
    nav.calls.length = 0;
    nav.queryDigest.mockClear();
    const again = await api.post('/api/tax/sync');
    expect(nav.calls[0].from).toBe('2026-03-01'); // 2026-04-15 − 45 nap
    expect(again.body.invoiceCount).toBe(1);
    // a NAV-ban javított összeg felülírja a régit
    nav.queryDigest.mockImplementation(async ({ page }) => ({ page, pages: 1, items: [inv('A-1', '2026-04-01', 999)] }));
    await api.post('/api/tax/sync');
    expect((await api.get('/api/tax/invoices?year=2026&month=4')).body).toEqual([expect.objectContaining({ invoiceNumber: 'A-1', netHuf: 999 })]);
  });

  it('NAV-hiba: 502 érthető üzenettel, az állapotban megjelenik; a sikeres futás törli; a részben letöltött adat megmarad', async () => {
    const nav = fakeNav([]);
    let calls = 0;
    nav.queryDigest.mockImplementation(async ({ page }) => {
      if (++calls === 2) throw new NavError('NAV hiba (INVALID_SECURITY_USER): Hibás jelszó');
      return { page, pages: 1, items: calls === 1 ? [inv('A-1', '2025-01-05', 10)] : [] };
    });
    const api = mk(nav);
    const bad = await api.post('/api/tax/sync');
    expect(bad.status).toBe(502);
    expect(bad.body.error).toContain('Hibás jelszó');
    let st = (await api.get('/api/tax')).body.nav;
    expect(st.lastError).toContain('Hibás jelszó');
    expect(st.invoiceCount).toBe(1); // az első szelet már bent van
    expect(st.lastSyncAt).toBeNull(); // sikertelen futás nem állítja be az utolsó szinkront → a következő ugyanonnan indul
    nav.queryDigest.mockImplementation(async ({ page }) => ({ page, pages: 1, items: [] }));
    expect((await api.post('/api/tax/sync')).status).toBe(200);
    st = (await api.get('/api/tax')).body.nav;
    expect(st.lastError).toBeNull();
    expect(st.lastSyncAt).toBe(NOW.toISOString());
  });

  it('túl sok oldal: hiba, a szinkron nem jelöli késznek a hiányos letöltést', async () => {
    const nav = fakeNav([]);
    nav.queryDigest.mockImplementation(async ({ page }) => ({ page, pages: 100000, items: [] }));
    const api = mk(nav);
    const r = await api.post('/api/tax/sync');
    expect(r.status).toBe(502);
    expect((await api.get('/api/tax')).body.nav).toMatchObject({ lastSyncAt: null, lastError: expect.stringContaining('Túl sok találat') });
  });

  it('egyszerre csak egy szinkron futhat', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const nav = fakeNav([]);
    nav.queryDigest.mockImplementation(async ({ page }) => { await gate; return { page, pages: 1, items: [] }; });
    const api = mk(nav);
    const first = api.post('/api/tax/sync').then((r) => r);
    await new Promise((r) => setTimeout(r, 30));
    expect((await api.post('/api/tax/sync')).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});

describe('/api/tax/settings', () => {
  it('mentés és validálás; a /api/settings érintetlen', async () => {
    const api = mk();
    const ok = await api.put('/api/tax/settings').send({ taxCostRate: 50, taxTbRate: 18.5, taxExemptIncome: 2000000 });
    expect(ok.body).toMatchObject({ taxCostRate: 50, taxSzjaRate: 15, taxExemptIncome: 2000000 });
    expect((await api.put('/api/tax/settings').send({ taxTbRate: 0.29, taxSzochoRate: 1.15 })).status).toBe(200); // lebegőpontos hiba nélkül
    for (const bad of [{ taxCostRate: 101 }, { taxSzjaRate: -1 }, { taxTbRate: 'x' }, { taxSzochoRate: 1.234 }, { taxExemptIncome: -5 }, { taxExemptIncome: 1.5 }]) {
      expect((await api.put('/api/tax/settings').send(bad)).status).toBe(400);
    }
    expect((await api.put('/api/tax/settings').set('Content-Type', 'application/json').send('[]')).status).toBe(400);
    expect((await api.get('/api/tax')).body.settings.taxCostRate).toBe(50); // a hibás kérések nem módosítottak
    expect((await api.get('/api/settings')).body).toEqual({ avgN: 3, forecastThreshold: 0 });
  });

  it('a beállítások az átlag hónapjait (avgN) használják a vetítéshez', async () => {
    const nav = fakeNav([inv('A-1', '2026-01-10', 100000), inv('A-2', '2026-02-10', 200000), inv('A-3', '2026-03-10', 900000)]);
    const api = mk(nav);
    await api.post('/api/tax/sync');
    expect((await api.get('/api/tax')).body.average).toBe(400000); // január–március / 3
    await api.put('/api/settings').send({ avgN: 1 });
    expect((await api.get('/api/tax')).body.average).toBe(900000);
  });
});

describe('export / import és séma', () => {
  it('az adó-beállítások a körbejárást túlélik; a számlák nem kerülnek az exportba és az import nem törli őket', async () => {
    const nav = fakeNav([inv('A-1', '2026-01-05', 100)]);
    const api = mk(nav);
    await api.post('/api/tax/sync');
    await api.put('/api/tax/settings').send({ taxSzochoRate: 12.5 });
    const exp = (await api.get('/api/export')).body;
    expect(exp.tax).toMatchObject({ taxSzochoRate: 12.5, taxCostRate: 45 });
    expect(exp.settings).toEqual({ avgN: 3, forecastThreshold: 0 });
    expect(JSON.stringify(exp)).not.toContain('A-1');
    const db2 = openDb(':memory:');
    const api2 = request(createApp({ db: db2, now: () => NOW }));
    expect((await api2.post('/api/import').send(exp)).status).toBe(200);
    expect((await api2.get('/api/tax')).body.settings.taxSzochoRate).toBe(12.5);
    db2.close();
    expect((await api.post('/api/import').send(exp)).status).toBe(200);
    expect((await api.get('/api/tax')).body.nav.invoiceCount).toBe(1);
  });

  it('az import az ismeretlen tax-kulcsokat nem írja a settings táblába, a belső állapotot (navLastSync) és az avgN-t nem érinti', async () => {
    const api = mk();
    const base = { format: 'haztartasi-koltsegkovet', version: 1, categories: ['Lakás'], months: [] };
    const evil = { ...base, tax: { taxCostRate: 50, avgN: 'abc', navLastSync: '2020-01-01', navLastError: { a: 1 }, evil: null } };
    expect((await api.post('/api/import').send(evil)).status).toBe(200);
    expect((await api.get('/api/settings')).body).toEqual({ avgN: 3, forecastThreshold: 0 });
    expect(db.prepare("SELECT key FROM settings WHERE key IN ('navLastSync', 'navLastError', 'evil')").all()).toEqual([]);
    expect((await api.get('/api/tax')).body.settings.taxCostRate).toBe(50); // az ismert kulcs átment
  });

  it('régi export (adó-adat nélkül) betölthető alapértékekkel; hibás adó-adat 400', async () => {
    const api = mk();
    await api.put('/api/tax/settings').send({ taxCostRate: 10 });
    const old = { format: 'haztartasi-koltsegkovet', version: 1, categories: ['Lakás'], months: [] };
    expect((await api.post('/api/import').send(old)).status).toBe(200);
    expect((await api.get('/api/tax')).body.settings.taxCostRate).toBe(45);
    for (const tax of ['x', { taxCostRate: 200 }, { taxExemptIncome: -1 }, { taxTbRate: 'y' }]) {
      expect((await api.post('/api/import').send({ ...old, tax })).status).toBe(400);
    }
  });

  it('a 4. verziójú adatbázis adatvesztés nélkül frissül; az új tábla és az alapértékek létrejönnek', () => {
    const old = new Database(':memory:');
    old.pragma('foreign_keys = ON');
    for (let i = 0; i < 4; i++) old.exec(MIGRATIONS[i]);
    old.pragma('user_version = 4');
    old.prepare('INSERT INTO months (year, month, other_costs) VALUES (2026, 3, 777)').run();
    migrate(old);
    expect(old.prepare('SELECT other_costs o FROM months').get().o).toBe(777);
    expect(old.prepare('SELECT COUNT(*) n FROM invoices').get().n).toBe(0);
    expect(old.prepare("SELECT value FROM settings WHERE key = 'taxExemptIncome'").get().value).toBe('1936800');
  });
});
