// NAV Online Számla API v3 – csak olvasás: a kiállított (OUTBOUND) számlák összesítői (queryInvoiceDigest).
// Specifikáció: https://github.com/nav-gov-hu/Online-Invoice (docs/API docs, src/schemas/.../invoiceApi.xsd)
import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

export const NAV_PROD_URL = 'https://api.onlineszamla.nav.gov.hu/invoiceService/v3';
export const NAV_TEST_URL = 'https://api-test.onlineszamla.nav.gov.hu/invoiceService/v3';
/** Egy lekérdezés legfeljebb 35 napot fedhet le (dateFrom–dateTo különbsége); 31 napos szeletekkel dolgozunk. */
export const MAX_RANGE_DAYS = 31;

const sha512 = (s) => crypto.createHash('sha512').update(s, 'utf8').digest('hex').toUpperCase();
const sha3 = (s) => crypto.createHash('sha3-512').update(s, 'utf8').digest('hex').toUpperCase();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export class NavError extends Error {
  constructor(message, { code, status } = {}) {
    super(message);
    this.name = 'NavError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Beállítás a környezeti változókból; ha bármelyik kötelező hiányzik, null (a funkció ki van kapcsolva).
 * NAV_LOGIN (technikai felhasználó), NAV_PASSWORD, NAV_SIGN_KEY (aláírókulcs), NAV_TAX_NUMBER (adószám, az első 8 számjegy).
 * Opcionális: NAV_BASE_URL (alap: éles; teszt: NAV_TEST_URL), NAV_SYNC_FROM (YYYY-MM-DD, innen tölt le először), NAV_CONTACT_EMAIL.
 */
export function navConfigFromEnv(env = process.env) {
  // A .env-ből (pl. Windows CRLF-fel) bekerülő szóközök/sorvégek érvénytelen aláírást okoznának.
  const t = (v) => (typeof v === 'string' ? v.trim() : v);
  const { NAV_LOGIN: login, NAV_PASSWORD: password, NAV_SIGN_KEY: signKey, NAV_TAX_NUMBER: tax } = Object.fromEntries(['NAV_LOGIN', 'NAV_PASSWORD', 'NAV_SIGN_KEY', 'NAV_TAX_NUMBER'].map((k) => [k, t(env[k])]));
  if (!login || !password || !signKey || !tax) return null;
  const taxNumber = String(tax).replace(/\D/g, '').slice(0, 8);
  if (taxNumber.length !== 8) return null;
  return {
    login,
    password,
    signKey,
    taxNumber,
    baseUrl: (t(env.NAV_BASE_URL) || NAV_PROD_URL).replace(/\/+$/, ''),
    syncFrom: /^\d{4}-\d{2}-\d{2}$/.test(t(env.NAV_SYNC_FROM) ?? '') ? t(env.NAV_SYNC_FROM) : null,
    contact: (env.NAV_CONTACT_EMAIL || '').trim() || 'home-finance-tracker@localhost',
  };
}

/** A queryInvoiceDigest kérés XML-je. `now` az időbélyeghez és az aláíráshoz, `requestId` tesztelhetőség miatt megadható. */
export function buildDigestRequest(cfg, { from, to, page }, now = new Date(), requestId = `HFT${now.getTime().toString(36)}${crypto.randomBytes(6).toString('hex')}`) {
  const timestamp = now.toISOString(); // YYYY-MM-DDThh:mm:ss.sssZ (UTC)
  const stamp = timestamp.replace(/[-:T]/g, '').slice(0, 14); // YYYYMMDDhhmmss
  const signature = sha3(requestId + stamp + cfg.signKey);
  return `<?xml version="1.0" encoding="UTF-8"?>
<QueryInvoiceDigestRequest xmlns="http://schemas.nav.gov.hu/OSA/3.0/api" xmlns:common="http://schemas.nav.gov.hu/NTCA/1.0/common">
<common:header><common:requestId>${esc(requestId)}</common:requestId><common:timestamp>${timestamp}</common:timestamp><common:requestVersion>3.0</common:requestVersion><common:headerVersion>1.0</common:headerVersion></common:header>
<common:user><common:login>${esc(cfg.login)}</common:login><common:passwordHash cryptoType="SHA-512">${sha512(cfg.password)}</common:passwordHash><common:taxNumber>${esc(cfg.taxNumber)}</common:taxNumber><common:requestSignature cryptoType="SHA3-512">${signature}</common:requestSignature></common:user>
<software><softwareId>HU-HOMEFINTRK-0001</softwareId><softwareName>Home Finance Tracker</softwareName><softwareOperation>LOCAL_SOFTWARE</softwareOperation><softwareMainVersion>1.0</softwareMainVersion><softwareDevName>Home Finance Tracker (self-hosted)</softwareDevName><softwareDevContact>${esc(cfg.contact)}</softwareDevContact></software>
<page>${page}</page>
<invoiceDirection>OUTBOUND</invoiceDirection>
<invoiceQueryParams><mandatoryQueryParams><invoiceIssueDate><dateFrom>${from}</dateFrom><dateTo>${to}</dateTo></invoiceIssueDate></mandatoryQueryParams></invoiceQueryParams>
</QueryInvoiceDigestRequest>`;
}

const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, isArray: (name) => name === 'invoiceDigest' });
const NUMBER = /^-?\d+(\.\d+)?$/;
const num = (v) => (typeof v === 'string' && NUMBER.test(v.trim()) ? Number(v) : NaN);
const first = (v) => (Array.isArray(v) ? v[0] : v);

/** A válasz feldolgozása: hiba esetén NavError, siker esetén {page, pages, items}. */
export function parseDigestResponse(xml, httpStatus = 200) {
  let doc;
  try {
    doc = parser.parse(xml);
  } catch {
    throw new NavError(`A NAV válasza nem értelmezhető (HTTP ${httpStatus})`, { status: httpStatus });
  }
  const digest = doc.QueryInvoiceDigestResponse;
  const root = digest ?? doc.GeneralErrorResponse ?? doc.GeneralExceptionResponse ?? null;
  // A GeneralExceptionResponse-ban a funcCode/errorCode/message közvetlenül a gyökér alatt van, a többinél a `result` alatt.
  const status = root?.result ?? root;
  // Siker csak akkor, ha ez a digest-válasz ÉS a funcCode kifejezetten OK; minden más (hiányzó result is) hiba.
  if (!digest || status?.funcCode !== 'OK') {
    const detail = first(first(root?.technicalValidationMessages)?.message ?? root?.technicalValidationMessages);
    const code = status?.errorCode;
    const msg = status?.message ?? (typeof detail === 'string' ? detail : null) ?? `HTTP ${httpStatus}`;
    throw new NavError(`NAV hiba${code ? ` (${code})` : ''}: ${msg}`, { code, status: httpStatus });
  }
  // Az XSD szerint az eredmény-elem kötelező: OK válasz nélküle nem tekinthető üres találati listának.
  const res = root.invoiceDigestResult;
  if (!res || typeof res !== 'object') throw new NavError('A NAV válasza hiányos (nincs invoiceDigestResult)', { status: httpStatus });
  const items = (res.invoiceDigest ?? []).map((d) => {
    const cur = d.currency;
    // A nettó Ft-összeg a mérvadó; ha hiányzik és a számla Ft-os, a devizás mező is Ft.
    let net = num(d.invoiceNetAmountHUF);
    if (Number.isNaN(net) && (cur === 'HUF' || cur === undefined)) net = num(d.invoiceNetAmount);
    // Hiányzó/értelmezhetetlen összeget nem nullázunk csendben: a szinkron hibával áll le, a hiba látszik a felületen.
    if (Number.isNaN(net)) throw new NavError(`A(z) ${d.invoiceNumber} számla nettó Ft-összege hiányzik vagy érvénytelen`, { status: httpStatus });
    return {
      invoiceNumber: String(d.invoiceNumber),
      operation: String(d.invoiceOperation),
      issueDate: String(d.invoiceIssueDate),
      batchIndex: Number.isInteger(Number(d.batchIndex)) ? Number(d.batchIndex) : 0, // csoportos módosító okirat: egy okirat több számlát módosíthat
      originalInvoiceNumber: d.originalInvoiceNumber ?? null,
      netHuf: Math.round(net),
      currency: cur ?? null,
      customer: d.customerName ?? null,
      paymentDate: d.paymentDate ?? null,
    };
  });
  return { page: Number(res.currentPage ?? 1), pages: Number(res.availablePage ?? 1), items };
}

/** Kliens: `fetchImpl` és `now` cserélhető a tesztekhez. */
export function createNavClient(cfg, { fetchImpl = fetch, now = () => new Date(), timeoutMs = 30000 } = {}) {
  async function queryDigest({ from, to, page = 1 }) {
    const body = buildDigestRequest(cfg, { from, to, page }, now());
    let res;
    let text;
    try {
      res = await fetchImpl(`${cfg.baseUrl}/queryInvoiceDigest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml; charset=UTF-8', Accept: 'application/xml' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text(); // a törzs olvasása közbeni megszakadás/időtúllépés is „nem érhető el”
    } catch (e) {
      const why = e.name === 'TimeoutError' ? 'időtúllépés' : [e.message, e.cause?.code ?? e.cause?.message].filter(Boolean).join(': ');
      throw new NavError(`A NAV nem érhető el: ${why}`);
    }
    return parseDigestResponse(text, res.status);
  }
  return { queryDigest, config: { baseUrl: cfg.baseUrl, syncFrom: cfg.syncFrom } };
}
