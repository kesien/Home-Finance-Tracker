import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { formatMoney, monthLabel, MONTH_NAMES } from '../format.js';

const STATUS = { actual: '', open: 'folyamatban', projected: 'becsült' };
const deadlineLabel = (d) => `${d.year}. ${MONTH_NAMES[d.month - 1]} ${d.day}.`;
/** "18,5" és "18.5" → 18.5; érvénytelenre null. */
const parsePercent = (t) => {
  const s = String(t).trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const v = Number(s);
  return v <= 100 ? v : null;
};
const fmtPercent = (v) => String(v).replace('.', ',');
/** Ft összeg: számjegyek, ezres tagolónak szóköz/pont (csak 3-as csoportokban); tizedesjegyet nem fogad el (különben 1936800.5 → 19368005). */
const parseHuf = (t) => {
  const s = String(t).trim().replace(/\s/g, '').replace(/,-$/, '');
  return /^\d+$/.test(s) || /^\d{1,3}(\.\d{3})+$/.test(s) ? Number(s.replace(/\./g, '')) : null;
};
const pctLeft = (cost) => Math.round((100 - cost) * 100) / 100;
const fmtDateTime = (iso) => new Date(iso).toLocaleString('hu-HU');

export default function TaxPage() {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState(null); // {kind, text}
  const [form, setForm] = useState(null);
  const [formMsg, setFormMsg] = useState(null);
  const dirty = useRef(false); // a felhasználó szerkesztett, még nem mentett mezőit a betöltés nem írhatja felül
  const latest = useRef(0); // csak a legutóbbi kérés válasza számít (évváltás, szinkron utáni újratöltés)
  const yearRef = useRef(year);
  yearRef.current = year;

  const load = useCallback(() => {
    const id = ++latest.current;
    const y = yearRef.current;
    api.get(`/tax?year=${y}`)
      .then((d) => {
        if (id !== latest.current || y !== yearRef.current) return;
        setData(d);
        if (!dirty.current) setForm({ cost: fmtPercent(d.settings.taxCostRate), szja: fmtPercent(d.settings.taxSzjaRate), tb: fmtPercent(d.settings.taxTbRate), szocho: fmtPercent(d.settings.taxSzochoRate), exempt: String(d.settings.taxExemptIncome) });
        setError('');
      })
      .catch((e) => { if (id === latest.current) setError(e.message); });
  }, []);
  useEffect(() => {
    // évváltáskor ne maradjon a régi év adata az új év címe alatt, és a régi hiba se
    setData(null);
    setError('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- számláló, nem DOM-csomópont: a leválasztáskor az éppen futó kérések érvénytelenítése a cél
    return () => { latest.current++; };
  }, [year, load]);

  async function syncNow() {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await api.post('/tax/sync');
      setSyncMsg({ kind: 'ok', text: `Szinkron kész: ${r.fetched} számla frissítve.` });
    } catch (e) {
      setSyncMsg({ kind: 'error', text: e.message });
    } finally {
      setSyncing(false);
      load();
    }
  }

  async function saveSettings(e) {
    e.preventDefault();
    const taxCostRate = parsePercent(form.cost);
    const taxSzjaRate = parsePercent(form.szja);
    const taxTbRate = parsePercent(form.tb);
    const taxSzochoRate = parsePercent(form.szocho);
    const taxExemptIncome = parseHuf(form.exempt);
    if ([taxCostRate, taxSzjaRate, taxTbRate, taxSzochoRate].includes(null)) return setFormMsg({ kind: 'error', text: 'A százalékok 0 és 100 közötti számok legyenek (legfeljebb 2 tizedes).' });
    if (taxExemptIncome === null) return setFormMsg({ kind: 'error', text: 'Az adómentes jövedelemhatár nemnegatív egész szám legyen (Ft).' });
    try {
      await api.put('/tax/settings', { taxCostRate, taxSzjaRate, taxTbRate, taxSzochoRate, taxExemptIncome });
      dirty.current = false;
      setFormMsg({ kind: 'ok', text: 'Elmentve.' });
      load();
    } catch (err) {
      setFormMsg({ kind: 'error', text: err.message });
    }
  }

  const header = (
    <div className="month-head">
      <button className="btn" onClick={() => setYear(year - 1)} aria-label="Előző év">‹</button>
      <h1>Adóbecslés – {year}</h1>
      <button className="btn" onClick={() => setYear(year + 1)} aria-label="Következő év">›</button>
    </div>
  );
  if (error && !data) return <>{header}<p className="error" role="alert">{error}</p></>;
  if (!data) return <>{header}<p className="muted">Betöltés…</p></>;

  const t = data.totals;
  const open = data.rows.find((r) => r.status === 'open');
  const nav = data.nav;
  const set = (k) => (e) => { dirty.current = true; setForm({ ...form, [k]: e.target.value }); setFormMsg(null); };

  return (
    <>
      {header}
      {error && <p className="error" role="alert">{error}</p>}
      {year !== new Date().getFullYear() && (
        <p className="warn" role="note">A kulcsok és az adómentes sáv nem évhez kötöttek: ez a nézet a most beállított értékekkel számol, ezért más évre pontatlan lehet (pl. a költséghányad 2027-től 50%).</p>
      )}
      <p className="muted small">
        Becslés a NAV Online Számlában kiállított számlák (nettó összeg, kiállítás hónapja szerint) alapján, átalányadózásra. Nem bevallás: a könyvelőd számától eltérhet.
        A járulék negyedévente számolódik és három hónapra egyenlően oszlik el, az szja havonta, az éves kumulált teher változása szerint.
      </p>

      <section className="card" style={{ margin: '1rem 0' }}>
        <h2>NAV Online Számla</h2>
        {!nav.configured ? (
          <p className="muted small">
            A kapcsolat nincs beállítva. Írd a projektkönyvtárban lévő <code>.env</code> fájlba (nincs verziókezelve, a <code>docker-compose.yml</code> mellé): <code>NAV_LOGIN</code>, <code>NAV_PASSWORD</code>, <code>NAV_SIGN_KEY</code>, <code>NAV_TAX_NUMBER</code> (a technikai felhasználó adatai a NAV Online Számla felületéről), majd <code>docker compose up -d</code>. Lásd a README-t.
          </p>
        ) : (
          <>
            <p className="muted small">
              {nav.lastSyncAt ? `Utolsó sikeres szinkron: ${fmtDateTime(nav.lastSyncAt)}` : 'Még nem volt sikeres szinkron'} · {nav.invoiceCount} számla letöltve. Az app 6 óránként magától is frissít.
            </p>
            {nav.lastError && <p className="error" role="alert">Az utolsó szinkron hibával állt le: {nav.lastError}</p>}
            <div>
              <button className="btn primary" onClick={syncNow} disabled={syncing}>{syncing ? 'Szinkronizálás…' : 'Szinkronizálás most'}</button>
            </div>
            {syncMsg && <p className={syncMsg.kind === 'error' ? 'error' : 'muted small'} role={syncMsg.kind === 'error' ? 'alert' : 'status'}>{syncMsg.text}</p>}
          </>
        )}
      </section>

      {open && (
        <div className="okbar" role="status" data-testid="setaside">
          {open.setAside > 0 ? (
            <>
              Erre a hónapra ({monthLabel(year, open.month)}) érdemes félretenni: <strong>{formatMoney(open.setAside)}</strong>
              {' '}(szja {formatMoney(open.szja)} + járulék {formatMoney(open.contrib)}).
            </>
          ) : (
            <>Erre a hónapra ({monthLabel(year, open.month)}) nem kell félretenni{open.setAside < 0 ? ' (a számlák korrekciója csökkentette az éves terhet, ez túlfizetést jelezhet)' : ''}.</>
          )}
          {' '}A hónap még nincs lezárva, ezért a bevételnél az eddigi összeg és az átlag ({formatMoney(data.average)}) közül a nagyobb számít.
        </div>
      )}

      <div className="grid cards">
        <div className="card"><span className="muted">Bevétel az évre (tény + becslés)</span><strong className="big">{formatMoney(t.revenue)}</strong><span className="muted small">ebből eddig: {formatMoney(t.actualRevenue)}</span></div>
        <div className="card"><span className="muted">Jövedelem ({pctLeft(data.settings.taxCostRate)}%)</span><strong className="big">{formatMoney(t.income)}</strong></div>
        <div className="card"><span className="muted">Adómentes sávból hátra (jövedelem)</span><strong className="big pos">{formatMoney(t.exemptLeft)}</strong>{t.exemptRevenue !== null && <span className="muted small">≈ {formatMoney(t.exemptRevenue)} bevételig nincs adó</span>}</div>
        <div className="card"><span className="muted">Becsült éves teher</span><strong className="big neg">{formatMoney(t.tax)}</strong><span className="muted small">szja {formatMoney(t.szja)} · tb {formatMoney(t.tb)} · szocho {formatMoney(t.szocho)}</span></div>
        <div className="card"><span className="muted">Egyenletesen elosztva / hó</span><strong className="big">{formatMoney(t.evenMonthly)}</strong><span className="muted small">tájékoztató: éves teher ÷ 12</span></div>
      </div>

      <section>
        <h2>Negyedévek</h2>
        <div className="table-wrap">
          <table className="plain">
            <thead><tr><th scope="col">Negyedév</th><th scope="col">Bevétel</th><th scope="col">Járulék</th><th scope="col">Szja</th><th scope="col">Összesen</th><th scope="col">Határidő</th></tr></thead>
            <tbody>
              {data.quarters.map((q) => (
                <tr key={q.quarter} className={q.projected ? 'muted' : ''}>
                  <th scope="row">{q.quarter}. negyedév{q.projected ? ' (becsült)' : ''}</th>
                  <td>{formatMoney(q.revenue)}</td>
                  <td>{formatMoney(q.contrib)}</td>
                  <td>{formatMoney(q.szja)}</td>
                  <td><strong>{formatMoney(q.setAside)}</strong></td>
                  <td>{deadlineLabel(q.deadline)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">A határidő a negyedévet követő hónap 12. napja körül van; a pontos napot a NAV évente közzéteszi.</p>
      </section>

      <section style={{ marginTop: '1.2rem' }}>
        <h2>Hónapról hónapra</h2>
        <div className="table-wrap">
          <table className="plain">
            <thead><tr><th scope="col">Hónap</th><th scope="col">Bevétel</th><th scope="col">Járulék</th><th scope="col">Szja</th><th scope="col">Félretenni</th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.month} className={r.status === 'projected' ? 'muted' : ''}>
                  <th scope="row">{monthLabel(year, r.month)}{STATUS[r.status] ? ` (${STATUS[r.status]})` : ''}</th>
                  <td>{formatMoney(r.amount)}</td>
                  <td>{formatMoney(r.contrib)}</td>
                  <td>{formatMoney(r.szja)}</td>
                  <td><strong>{formatMoney(r.setAside)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">Becsült hónapok bevétele: az utolsó {data.avgN} lezárt hónap átlaga ({data.monthsUsed} hónap alapján). Az átlag hónapjainak számát a Beállításokban állíthatod.</p>
      </section>

      <details className="data-table" style={{ marginTop: '1.2rem' }}>
        <summary>Kulcsok és adómentes sáv</summary>
        <form className="form" onSubmit={saveSettings}>
          <label>Költséghányad (%)<input inputMode="decimal" value={form.cost} onChange={set('cost')} /></label>
          <label>Szja (%)<input inputMode="decimal" value={form.szja} onChange={set('szja')} /></label>
          <label>Tb-járulék (%)<input inputMode="decimal" value={form.tb} onChange={set('tb')} /></label>
          <label>Szocho (%)<input inputMode="decimal" value={form.szocho} onChange={set('szocho')} /></label>
          <label>Adómentes jövedelemhatár (Ft / év)<input inputMode="numeric" value={form.exempt} onChange={set('exempt')} /></label>
          <div><button className="btn primary">Mentés</button></div>
          {formMsg && <p className={formMsg.kind === 'error' ? 'error' : 'muted small'} role={formMsg.kind === 'error' ? 'alert' : 'status'}>{formMsg.text}</p>}
          <p className="muted small">Az alapértékek 2026-ra: költséghányad 45% (2027-től 50%), szja 15%, tb 18,5%, szocho 13%, adómentes jövedelem 1 936 800 Ft (az éves minimálbér fele). Évente ellenőrizd a könyvelőddel.</p>
        </form>
      </details>
    </>
  );
}
