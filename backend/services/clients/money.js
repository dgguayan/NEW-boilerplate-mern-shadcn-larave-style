export const DEAL_STAGES = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];
export const STAGE_PROBABILITY = { lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 };

export const cents = (x) => Math.round((Number(x || 0) + Number.EPSILON) * 100) / 100;

// Totals are always computed here, never trusted from the client. Each line is rounded to cents.
export function invoiceTotals(invoice, now = new Date()) {
  let subtotal = 0;
  let tax = 0;
  for (const item of invoice.items || []) {
    const line = cents((item.quantity || 0) * (item.unitPrice || 0));
    subtotal = cents(subtotal + line);
    tax = cents(tax + cents(line * (item.taxRate || 0) / 100));
  }
  const discount = cents(invoice.discount);
  const total = cents(subtotal + tax - discount);
  const paid = cents((invoice.payments || []).reduce((n, p) => n + (p.amount || 0), 0));
  const balance = cents(total - paid);
  let state;
  if (invoice.status === 'void') state = 'void';
  else if (invoice.status === 'draft') state = 'draft';
  else if (invoice.status === 'paid' || balance <= 0) state = 'paid';
  else if (invoice.dueDate && new Date(invoice.dueDate) < now) state = 'overdue';
  else if (paid > 0) state = 'partly_paid';
  else state = 'sent';
  return { subtotal, tax, discount, total, paid, balance, state };
}
