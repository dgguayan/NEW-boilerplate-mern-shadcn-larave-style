// Unit tests for the pure clients modules (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { invoiceTotals, DEAL_STAGES, STAGE_PROBABILITY } from '../services/clients/money.js';
import { healthScore } from '../services/clients/health.js';

const now = new Date('2026-06-15T12:00:00Z');
const items = [
  { quantity: 0.5, unitPrice: 199.99, taxRate: 7.25 },
  { quantity: 3, unitPrice: 10, taxRate: 0 },
];

test('invoiceTotals rounds each line to cents and adds up exactly', () => {
  const t = invoiceTotals({ status: 'sent', items, discount: 5, dueDate: new Date('2026-07-01') }, now);
  assert.equal(t.subtotal, 130);
  assert.equal(t.tax, 7.25);
  assert.equal(t.discount, 5);
  assert.equal(t.total, 132.25);
  assert.equal(t.paid, 0);
  assert.equal(t.balance, 132.25);
  assert.equal(t.state, 'sent');
});

test('invoiceTotals derives partly_paid, overdue, paid, draft and void', () => {
  const base = { items, discount: 5, dueDate: new Date('2026-07-01') };
  const partly = invoiceTotals({ ...base, status: 'sent', payments: [{ amount: 50 }] }, now);
  assert.equal(partly.paid, 50);
  assert.equal(partly.balance, 82.25);
  assert.equal(partly.state, 'partly_paid');
  const late = { ...base, dueDate: new Date('2026-06-01') };
  assert.equal(invoiceTotals({ ...late, status: 'sent' }, now).state, 'overdue');
  assert.equal(invoiceTotals({ ...late, status: 'sent', payments: [{ amount: 10 }] }, now).state, 'overdue');
  assert.equal(invoiceTotals({ ...late, status: 'sent', payments: [{ amount: 132.25 }] }, now).state, 'paid');
  assert.equal(invoiceTotals({ ...late, status: 'paid', payments: [{ amount: 132.25 }] }, now).state, 'paid');
  assert.equal(invoiceTotals({ ...late, status: 'draft' }, now).state, 'draft');
  assert.equal(invoiceTotals({ ...late, status: 'void' }, now).state, 'void');
});

test('deal stages and probabilities', () => {
  assert.deepEqual(DEAL_STAGES, ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
  assert.deepEqual(STAGE_PROBABILITY, { lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 });
});

const sum = (h) => h.factors.reduce((n, f) => n + f.points, 0);

test('healthScore is healthy for recent contact, no overdue, happy', () => {
  const h = healthScore({ daysSinceContact: 3, overdueAmount: 0, outstandingAmount: 500, projectsOnTrack: 2, projectsLate: 0, openDeals: 1, sentiment: 'happy' });
  assert.equal(h.score, 100);
  assert.equal(h.band, 'healthy');
  assert.equal(sum(h), h.score);
  assert.deepEqual(h.factors.map((f) => f.max), [30, 25, 20, 10, 15]);
});

test('healthScore is at_risk for stale contact, overdue and at_risk sentiment', () => {
  const h = healthScore({ daysSinceContact: 120, overdueAmount: 400, outstandingAmount: 500, projectsOnTrack: 0, projectsLate: 2, openDeals: 0, sentiment: 'at_risk' });
  assert.equal(h.score, 0);
  assert.equal(h.band, 'at_risk');
  assert.equal(sum(h), h.score);
});

test('healthScore scales contact linearly and bands the middle', () => {
  const h = healthScore({ daysSinceContact: 52, overdueAmount: 0, outstandingAmount: 0, projectsOnTrack: 0, projectsLate: 0, openDeals: 0, sentiment: 'neutral' });
  assert.equal(h.factors[0].points, 15);
  assert.equal(h.score, 15 + 25 + 20 + 0 + 8);
  assert.equal(h.band, 'attention');
  assert.equal(sum(h), h.score);
});

test('invoiceTotals: overdue only after the due day has ended', () => {
  const inv = { status: 'sent', items: [{ quantity: 1, unitPrice: 100 }], dueDate: new Date('2026-06-15T00:00:00Z') };
  assert.equal(invoiceTotals(inv, new Date('2026-06-15T00:00:00Z')).state, 'sent');
  assert.equal(invoiceTotals(inv, new Date('2026-06-15T23:59:59Z')).state, 'sent');
  assert.equal(invoiceTotals(inv, new Date('2026-06-16T00:00:00Z')).state, 'overdue');
  assert.equal(invoiceTotals({ ...inv, payments: [{ amount: 10 }] }, new Date('2026-06-15T12:00:00Z')).state, 'partly_paid');
});

test('healthScore without money ignores invoices and rescales to 0-100', () => {
  const base = { daysSinceContact: 3, projectsOnTrack: 1, openDeals: 1, sentiment: 'happy', outstandingAmount: 100 };
  const clean = healthScore({ ...base, overdueAmount: 0, money: false });
  const late = healthScore({ ...base, overdueAmount: 100, money: false });
  assert.ok(!clean.factors.some((f) => f.key === 'invoices'));
  assert.equal(clean.score, 100);
  assert.deepEqual(late, clean);
  const mid = healthScore({ daysSinceContact: 200, projectsOnTrack: 0, projectsLate: 1, openDeals: 0, sentiment: 'neutral', money: false });
  assert.equal(mid.score, Math.round((mid.factors.reduce((n, f) => n + f.points, 0) / 75) * 100));
});
