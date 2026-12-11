// Átalányadó-becslés: beállítások, a NAV-ból letöltött számlák és a becslés összeállítása.
import { estimateYear, TAX_DEFAULTS, TAX_KEYS, invalidTaxKeys } from './tax.js';
import { NavError } from './nav.js';
import { HttpError } from './service.js';

const bad = (m) => new HttpError(400, m);

const pad = (n) => String(n).padStart(2, '0');
/** Helyi dátum YYYY-MM-DD (a TZ szerinti nap, mint a napi mentésnél). */
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return ymd(t);
}
/** Utolsó szinkron óta ennyi napot töltünk le újra: a visszadátumozott vagy később feltöltött számlák miatt. */
const OVERLAP_DAYS = 45;
const CHUNK_DAYS = 30; // dateTo − dateFrom (a NAV max. 35 napot enged)
const MAX_PAGES = 500;

export function createTaxService(db, { nav = null, now = () => new Date() } = {}) {
  const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const putSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));

  function getTaxSettings() {
    const rows = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, Number(r.value)]));
    return Object.fromEntries(TAX_KEYS.map((k) => [k, Number.isFinite(rows[k]) ? rows[k] : TAX_DEFAULTS[k]]));
  }
  function updateTaxSettings(body) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw bad('A kérés törzse JSON objektum legyen');
    const next = { ...getTaxSettings(), ...body };
    const wrong = invalidTaxKeys(next);
    if (wrong.length) throw bad(`Érvénytelen érték: ${wrong.join(', ')} (százalék: 0–100, legfeljebb 2 tizedes; adómentes határ: nemnegatív egész Ft)`);
    db.transaction(() => { for (const k of TAX_KEYS) putSetting(k, next[k]); })();
    return getTaxSettings();
  }

  /** Hónaponkénti nettó bevétel a letöltött számlákból (a módosító/stornó okiratok eltérése is beleszámít). */
  const monthlyRevenue = () =>
    db.prepare("SELECT CAST(substr(issue_date, 1, 4) AS INTEGER) AS year, CAST(substr(issue_date, 6, 2) AS INTEGER) AS month, SUM(net_huf) AS amount FROM invoices GROUP BY 1, 2").all();

  function syncStatus() {
    return {
      configured: !!nav,
      lastSyncAt: getSetting('navLastSyncAt') ?? null,
      lastError: getSetting('navLastError') ?? null,
      invoiceCount: db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n,
    };
  }

  function taxYear(year) {
    const n = now();
    const y = year === undefined ? n.getFullYear() : year;
    if (!Number.isInteger(y) || y < 2000 || y > 2100) throw bad('year: érvénytelen év');
    const history = monthlyRevenue();
    const amounts = {};
    for (const h of history) if (h.year === y) amounts[h.month] = h.amount;
    const avgN = Number(getSetting('avgN') ?? 3);
    const est = estimateYear({ year: y, amounts, settings: getTaxSettings(), now: { year: n.getFullYear(), month: n.getMonth() + 1 }, avgMonths: avgN, history });
    return { ...est, avgN, nav: syncStatus() };
  }

  function listInvoices(year, month) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) throw bad('year/month: érvénytelen');
    const prefix = `${year}-${pad(month)}-`;
    return db
      .prepare('SELECT invoice_number AS invoiceNumber, batch_index AS batchIndex, original_invoice_number AS originalInvoiceNumber, operation, issue_date AS issueDate, net_huf AS netHuf, currency, customer, payment_date AS paymentDate FROM invoices WHERE issue_date LIKE ? ORDER BY issue_date, invoice_number, batch_index')
      .all(`${prefix}%`);
  }

  let running = false;
  /** Letölti az új és a nemrég kiállított számlákat; idempotens (sorszám szerint felülír). */
  async function sync() {
    if (!nav) throw new HttpError(409, 'A NAV-kapcsolat nincs beállítva (NAV_LOGIN, NAV_PASSWORD, NAV_SIGN_KEY, NAV_TAX_NUMBER)');
    if (running) throw new HttpError(409, 'A szinkron már fut');
    running = true;
    const upsert = db.prepare(
      `INSERT INTO invoices (invoice_number, batch_index, original_invoice_number, operation, issue_date, net_huf, currency, customer, payment_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(invoice_number, batch_index) DO UPDATE SET original_invoice_number = excluded.original_invoice_number, operation = excluded.operation,
         issue_date = excluded.issue_date, net_huf = excluded.net_huf, currency = excluded.currency, customer = excluded.customer, payment_date = excluded.payment_date`,
    );
    try {
      const today = ymd(now());
      const last = getSetting('navLastSync');
      let from = last ? addDays(last, -OVERLAP_DAYS) : (nav.config.syncFrom ?? `${now().getFullYear() - 1}-01-01`);
      let fetched = 0;
      while (from <= today) {
        const to = addDays(from, CHUNK_DAYS) < today ? addDays(from, CHUNK_DAYS) : today;
        for (let page = 1, pages = 1; page <= pages && page <= MAX_PAGES; page++) {
          const r = await nav.queryDigest({ from, to, page });
          pages = r.pages;
          // Ne vágjuk le csendben a találati listát: inkább hiba, hogy a szinkron ne jelölje késznek a hiányos letöltést.
          if (pages > MAX_PAGES) throw new NavError(`Túl sok találat (${from} – ${to}): ${pages} oldal`);
          db.transaction(() => { for (const i of r.items) upsert.run(i.invoiceNumber, i.batchIndex ?? 0, i.originalInvoiceNumber ?? null, i.operation, i.issueDate, i.netHuf, i.currency, i.customer, i.paymentDate); })();
          fetched += r.items.length;
        }
        from = addDays(to, 1);
      }
      putSetting('navLastSync', today);
      putSetting('navLastSyncAt', now().toISOString());
      db.prepare("DELETE FROM settings WHERE key = 'navLastError'").run();
      return { fetched, ...syncStatus() };
    } catch (e) {
      if (!(e instanceof NavError) && !(e instanceof HttpError)) throw e;
      putSetting('navLastError', e.message);
      throw e instanceof NavError ? new HttpError(502, e.message) : e;
    } finally {
      running = false;
    }
  }

  return { getTaxSettings, updateTaxSettings, taxYear, listInvoices, sync, syncStatus };
}
