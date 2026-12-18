export const DEAL_STAGES = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];
export const STAGE_PROBABILITY = { lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 };

const DAY = 86_400_000;
// An invoice is overdue only once its due day is over (the due date is the start of that day).
// Keep identical to isOverdue in frontend/src/components/clients/format.js.
export const isOverdue = (dueDate, now = new Date()) => Boolean(dueDate) && new Date(dueDate).getTime() + DAY <= new Date(now).getTime();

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
  else if (isOverdue(invoice.dueDate, now)) state = 'overdue';
  else if (paid > 0) state = 'partly_paid';
  else state = 'sent';
  return { subtotal, tax, discount, total, paid, balance, state };
}
