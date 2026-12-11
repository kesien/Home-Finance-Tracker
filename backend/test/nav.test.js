import { describe, it, expect, vi } from 'vitest';
import { buildDigestRequest, parseDigestResponse, createNavClient, navConfigFromEnv, NavError, NAV_PROD_URL } from '../src/nav.js';

const cfg = { login: 'user15chars0000', password: 'titok', signKey: 'ac-ac3a-7f661bff7d342N43CYX4U9FG', taxNumber: '12345678', baseUrl: NAV_PROD_URL, contact: 'a@b.hu' };

export const okXml = (items, { page = 1, pages = 1 } = {}) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<QueryInvoiceDigestResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api" xmlns:ns2="http://schemas.nav.gov.hu/NTCA/1.0/common">
<ns2:header><ns2:requestId>X</ns2:requestId><ns2:timestamp>2026-01-01T00:00:00.000Z</ns2:timestamp><ns2:requestVersion>3.0</ns2:requestVersion><ns2:headerVersion>1.0</ns2:headerVersion></ns2:header>
<ns2:result><ns2:funcCode>OK</ns2:funcCode></ns2:result>
<invoiceDigestResult><currentPage>${page}</currentPage><availablePage>${pages}</availablePage>${items.map((i) => `<invoiceDigest>
<invoiceNumber>${i.n}</invoiceNumber>${i.batch ? `<batchIndex>${i.batch}</batchIndex>` : ''}${i.orig ? `<originalInvoiceNumber>${i.orig}</originalInvoiceNumber>` : ''}<invoiceOperation>${i.op ?? 'CREATE'}</invoiceOperation><invoiceCategory>NORMAL</invoiceCategory>
<invoiceIssueDate>${i.date}</invoiceIssueDate><supplierTaxNumber>12345678</supplierTaxNumber><supplierName>Én</supplierName>
<customerName>${i.customer ?? 'Vevő Kft.'}</customerName>${i.pay ? `<paymentDate>${i.pay}</paymentDate>` : ''}<currency>${i.cur ?? 'HUF'}</currency>
${i.net !== undefined ? `<invoiceNetAmount>${i.netOrig ?? i.net}</invoiceNetAmount>` : ''}${i.netHuf !== undefined ? `<invoiceNetAmountHUF>${i.netHuf}</invoiceNetAmountHUF>` : i.net !== undefined ? `<invoiceNetAmountHUF>${i.net}</invoiceNetAmountHUF>` : ''}
<insDate>2026-01-02T10:00:00.000Z</insDate></invoiceDigest>`).join('')}</invoiceDigestResult>
</QueryInvoiceDigestResponse>`;

const errXml = `<GeneralErrorResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api" xmlns:ns2="http://schemas.nav.gov.hu/NTCA/1.0/common"><ns2:result><ns2:funcCode>ERROR</ns2:funcCode><ns2:errorCode>INVALID_SECURITY_USER</ns2:errorCode><ns2:message>Hibás jelszó</ns2:message></ns2:result></GeneralErrorResponse>`;

describe('NAV kérés', () => {
  it('az aláírás a NAV hivatalos mintájával megegyező (queryInvoiceDigest minta)', () => {
    // sample/API sample/queryInvoiceDigest_outbound_query_params.xml: requestId + időbélyeg + aláírókulcs → SHA3-512
    const xml = buildDigestRequest(cfg, { from: '2019-01-01', to: '2019-01-28', page: 1 }, new Date('2019-09-11T12:16:48.177Z'), 'RID242585074285');
    expect(xml).toContain('cryptoType="SHA3-512">DB5EB960D80F120F2EEE21F6F46E21FB47CE5925EB7E6F8A72CFC12A24F3E1AB1C5D17EBD60163933457108C8D46C2B297F2CE8357C973AEE76A68CA5F70B6C6<');
  });
  it('a jelszó SHA-512 hash-ként kerül a kérésbe, sosem nyersen; a kulcsok nem szerepelnek', () => {
    const xml = buildDigestRequest(cfg, { from: '2026-01-01', to: '2026-01-31', page: 2 }, new Date('2026-02-01T10:00:00.000Z'));
    expect(xml).not.toContain('titok');
    expect(xml).not.toContain(cfg.signKey);
    expect(xml).toMatch(/passwordHash cryptoType="SHA-512">[0-9A-F]{128}</);
    expect(xml).toContain('<invoiceDirection>OUTBOUND</invoiceDirection>');
    expect(xml).toContain('<page>2</page>');
    expect(xml).toContain('<dateFrom>2026-01-01</dateFrom><dateTo>2026-01-31</dateTo>');
    expect(xml).toMatch(/<common:requestId>[+a-zA-Z0-9_]{1,30}<\/common:requestId>/);
    expect(xml).toContain('<softwareId>HU-HOMEFINTRK-0001</softwareId>');
  });
  it('a kérésbe kerülő szöveg XML-escape-elt', () => {
    expect(buildDigestRequest({ ...cfg, contact: 'a<b>&"@x.hu' }, { from: '2026-01-01', to: '2026-01-02', page: 1 })).toContain('a&lt;b&gt;&amp;&quot;@x.hu');
  });
});

describe('NAV válasz', () => {
  it('a számlaösszesítők feldolgozása, névtér-előtagtól függetlenül', () => {
    const r = parseDigestResponse(okXml([{ n: 'A-1', date: '2026-01-05', net: '100000', pay: '2026-01-20' }, { n: 'A-2', op: 'STORNO', date: '2026-01-09', net: '-20000.4' }], { page: 1, pages: 3 }));
    expect(r.page).toBe(1);
    expect(r.pages).toBe(3);
    expect(r.items).toEqual([
      { invoiceNumber: 'A-1', batchIndex: 0, originalInvoiceNumber: null, operation: 'CREATE', issueDate: '2026-01-05', netHuf: 100000, currency: 'HUF', customer: 'Vevő Kft.', paymentDate: '2026-01-20' },
      { invoiceNumber: 'A-2', batchIndex: 0, originalInvoiceNumber: null, operation: 'STORNO', issueDate: '2026-01-09', netHuf: -20000, currency: 'HUF', customer: 'Vevő Kft.', paymentDate: null },
    ]);
  });
  it('egyetlen számla is tömbként jön; üres találati lista is rendben van', () => {
    expect(parseDigestResponse(okXml([{ n: 'A-1', date: '2026-01-05', net: '5' }])).items).toHaveLength(1);
    expect(parseDigestResponse(okXml([])).items).toEqual([]);
  });
  it('devizás számlánál a Ft-összeg (invoiceNetAmountHUF) számít', () => {
    expect(parseDigestResponse(okXml([{ n: 'E-1', date: '2026-01-05', cur: 'EUR', netOrig: '1000', netHuf: '400000' }])).items[0].netHuf).toBe(400000);
  });
  it('csoportos módosító okirat: a batchIndex és az eredeti számla sorszáma megmarad', () => {
    const r = parseDigestResponse(okXml([{ n: 'M-1', op: 'MODIFY', date: '2026-01-05', net: '-100', batch: 2, orig: 'A-7' }]));
    expect(r.items[0]).toMatchObject({ invoiceNumber: 'M-1', batchIndex: 2, originalInvoiceNumber: 'A-7', netHuf: -100 });
  });
  it('GeneralExceptionResponse (a funcCode közvetlenül a gyökér alatt) hiba, nem csendes siker', () => {
    const xml = '<GeneralExceptionResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api"><funcCode>ERROR</funcCode><errorCode>OPERATION_FAILED</errorCode><message>Belső hiba</message></GeneralExceptionResponse>';
    expect(() => parseDigestResponse(xml, 400)).toThrow(/OPERATION_FAILED.*Belső hiba/);
  });
  it('a digest-válasz is csak kifejezett OK funcCode-dal fogadható el (hiányzó result = hiba)', () => {
    const noResult = '<QueryInvoiceDigestResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api"><invoiceDigestResult><currentPage>1</currentPage><availablePage>1</availablePage></invoiceDigestResult></QueryInvoiceDigestResponse>';
    expect(() => parseDigestResponse(noResult)).toThrow(NavError);
    expect(() => parseDigestResponse(noResult.replace('<invoiceDigestResult>', '<result><funcCode>WARN</funcCode></result><invoiceDigestResult>'))).toThrow(NavError);
  });
  it('OK funcCode, de invoiceDigestResult nélkül: hiba, nem üres lista', () => {
    const xml = '<QueryInvoiceDigestResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api" xmlns:c="http://schemas.nav.gov.hu/NTCA/1.0/common"><c:result><c:funcCode>OK</c:funcCode></c:result></QueryInvoiceDigestResponse>';
    expect(() => parseDigestResponse(xml)).toThrow(/hiányos/);
  });
  it('a GeneralErrorResponse technikai validációs üzenete is bekerül a hibába', () => {
    const xml = '<GeneralErrorResponse xmlns="http://schemas.nav.gov.hu/OSA/3.0/api" xmlns:c="http://schemas.nav.gov.hu/NTCA/1.0/common"><c:result><c:funcCode>ERROR</c:funcCode><c:errorCode>INVALID_REQUEST</c:errorCode></c:result><technicalValidationMessages><validationResultCode>ERROR</validationResultCode><message>Hibás dátumtartomány</message></technicalValidationMessages></GeneralErrorResponse>';
    expect(() => parseDigestResponse(xml, 400)).toThrow(/INVALID_REQUEST.*Hibás dátumtartomány/);
  });
  it('devizás számlánál hiányzó vagy értelmezhetetlen Ft-összeg hiba, nem csendes 0', () => {
    const eur = okXml([{ n: 'E-1', date: '2026-01-05', cur: 'EUR', net: '1000' }]);
    expect(eur).toContain('<invoiceNetAmountHUF>1000</invoiceNetAmountHUF>'); // a teszt alapja valóban tartalmazza a mezőt
    expect(() => parseDigestResponse(eur.replace('<invoiceNetAmountHUF>1000</invoiceNetAmountHUF>', ''))).toThrow(/E-1.*Ft-összege/); // deviza + csak devizás összeg → nem Ft
    expect(() => parseDigestResponse(okXml([{ n: 'E-2', date: '2026-01-05', net: '0x10' }]))).toThrow(NavError);
    expect(() => parseDigestResponse(okXml([{ n: 'E-3', date: '2026-01-05', net: '1e3' }]))).toThrow(NavError);
  });
  it('hibaválasz NavError-t ad kóddal és üzenettel', () => {
    expect(() => parseDigestResponse(errXml, 401)).toThrow(NavError);
    try { parseDigestResponse(errXml, 401); } catch (e) { expect(e.code).toBe('INVALID_SECURITY_USER'); expect(e.message).toContain('Hibás jelszó'); }
  });
  it('értelmezhetetlen válasz (pl. HTML hibaoldal) NavError', () => {
    expect(() => parseDigestResponse('<html><body>502</body></html>', 502)).toThrow(NavError);
    expect(() => parseDigestResponse('', 500)).toThrow(NavError);
  });
});

describe('NAV kliens', () => {
  it('a megfelelő végpontra POST-ol; hálózati hibából érthető NavError lesz', async () => {
    const f = vi.fn().mockResolvedValue({ status: 200, text: () => Promise.resolve(okXml([])) });
    await createNavClient(cfg, { fetchImpl: f }).queryDigest({ from: '2026-01-01', to: '2026-01-30' });
    expect(f.mock.calls[0][0]).toBe(`${NAV_PROD_URL}/queryInvoiceDigest`);
    expect(f.mock.calls[0][1].method).toBe('POST');
    const down = createNavClient(cfg, { fetchImpl: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) });
    await expect(down.queryDigest({ from: '2026-01-01', to: '2026-01-30' })).rejects.toThrow(/nem érhető el: ECONNREFUSED/);
    // a mögöttes ok (cause) is látszik
    const cause = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
    await expect(createNavClient(cfg, { fetchImpl: vi.fn().mockRejectedValue(cause) }).queryDigest({ from: '2026-01-01', to: '2026-01-30' })).rejects.toThrow(/fetch failed: ENOTFOUND/);
    // a válasz törzsének olvasása közbeni hiba is NavError (nem 500-as szerverhiba)
    const broken = vi.fn().mockResolvedValue({ status: 200, text: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })) });
    await expect(createNavClient(cfg, { fetchImpl: broken }).queryDigest({ from: '2026-01-01', to: '2026-01-30' })).rejects.toThrow(/időtúllépés/);
  });
});

describe('navConfigFromEnv', () => {
  const env = { NAV_LOGIN: 'l', NAV_PASSWORD: 'p', NAV_SIGN_KEY: 'k', NAV_TAX_NUMBER: '12345678-1-23' };
  it('hiányzó kötelező érték → null (kikapcsolt funkció)', () => {
    expect(navConfigFromEnv({})).toBeNull();
    expect(navConfigFromEnv({ ...env, NAV_PASSWORD: '' })).toBeNull();
    expect(navConfigFromEnv({ ...env, NAV_TAX_NUMBER: '123' })).toBeNull();
  });
  it('a környezeti értékek körüli szóköz és sorvég (Windows CRLF) levágódik', () => {
    const c = navConfigFromEnv({ ...env, NAV_SIGN_KEY: 'kulcs\r', NAV_LOGIN: ' l ', NAV_BASE_URL: 'https://x/v3\r', NAV_SYNC_FROM: '2026-01-01\r' });
    expect(c).toMatchObject({ signKey: 'kulcs', login: 'l', baseUrl: 'https://x/v3', syncFrom: '2026-01-01' });
  });
  it('az adószám első 8 számjegye kell; az alapértelmezett az éles végpont', () => {
    const c = navConfigFromEnv(env);
    expect(c).toMatchObject({ taxNumber: '12345678', baseUrl: NAV_PROD_URL, syncFrom: null });
    expect(navConfigFromEnv({ ...env, NAV_SYNC_FROM: '2025-03-01', NAV_BASE_URL: 'https://x/v3/' })).toMatchObject({ syncFrom: '2025-03-01', baseUrl: 'https://x/v3' });
    expect(navConfigFromEnv({ ...env, NAV_SYNC_FROM: 'holnap' }).syncFrom).toBeNull();
  });
});
