import { Router } from 'express';
import { HttpError } from './service.js';

const wrap = (fn) => (q, res, next) => Promise.resolve(fn(q, res)).catch(next);
const optInt = (v) => (v === undefined ? undefined : Number(v));

/** Átalányadó-becslés végpontjai: /api/tax… */
export function createTaxRouter(tax) {
  const r = Router();
  r.get('/tax', (q, res) => res.json(tax.taxYear(optInt(q.query.year))));
  r.get('/tax/invoices', (q, res) => res.json(tax.listInvoices(Number(q.query.year), Number(q.query.month))));
  r.put('/tax/settings', (q, res) => res.json(tax.updateTaxSettings(q.body)));
  r.post('/tax/sync', wrap(async (_q, res) => res.json(await tax.sync())));
  // eslint-disable-next-line no-unused-vars
  r.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Szerverhiba' });
  });
  return r;
}
