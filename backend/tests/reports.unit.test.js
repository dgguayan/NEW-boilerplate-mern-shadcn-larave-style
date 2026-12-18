import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buckets, resolveRange } from '../services/reports/range.js';
import { drillPath } from '../services/reports/drill.js';
import { changeOf, runQuery } from '../services/reports/engine.js';

test('last month is the whole month in the viewer’s zone', () => {
  const range = resolveRange({ preset: 'lastMonth' }, 'Asia/Manila', new Date('2026-04-01T00:30:00Z'));
  assert.equal(range.start.toISOString(), '2026-02-28T16:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-03-31T16:00:00.000Z');
  assert.equal(range.previous, null);
});

test('compare previous is an equal span ending where the range starts', () => {
  const range = resolveRange({ preset: 'last90', compare: 'previous' }, 'UTC', new Date('2026-06-15T10:00:00Z'));
  assert.equal(range.previous.end.getTime(), range.start.getTime());
  assert.equal(range.end - range.start, range.start - range.previous.start);
  assert.equal(range.end - range.start, 90 * 86_400_000);
});

test('compare year is the same dates one year earlier', () => {
  const range = resolveRange({ from: '2026-03-01', to: '2026-03-31', compare: 'year' }, 'UTC');
  assert.equal(range.previous.start.toISOString(), '2025-03-01T00:00:00.000Z');
  assert.equal(range.previous.end.toISOString(), '2025-04-01T00:00:00.000Z');
});

test('a custom “to” includes the whole day', () => {
  const range = resolveRange({ from: '2026-03-01', to: '2026-03-01' }, 'UTC');
  assert.equal(range.end - range.start, 86_400_000);
});

test('bad ranges are 422', () => {
  assert.throws(() => resolveRange({ from: '2025-01-01', to: '2026-02-05' }, 'UTC'), { status: 422 });
  assert.throws(() => resolveRange({ from: '2026-03-05', to: '2026-03-01' }, 'UTC'), { status: 422 });
  assert.throws(() => resolveRange({ preset: 'last7' }, 'Not/AZone'), { status: 422 });
});

test('monthly buckets across a DST change have no gap or doubled day', () => {
  const range = resolveRange({ from: '2026-03-01', to: '2026-04-30' }, 'America/New_York');
  const list = buckets(range.start, range.end, 'month', 'America/New_York');
  assert.deepEqual(list.map((b) => b.key), ['2026-03-01', '2026-04-01']);
  assert.equal(list[0].end.getTime(), list[1].start.getTime());
});

test('weeks start on Monday', () => {
  const list = buckets(new Date('2026-03-04T00:00:00Z'), new Date('2026-03-20T00:00:00Z'), 'week', 'UTC');
  assert.deepEqual(list.map((b) => b.key), ['2026-03-02', '2026-03-09', '2026-03-16']);
});

test('a payment at 23:30 UTC on 31 March falls in April for Manila', () => {
  const range = resolveRange({ from: '2026-03-01', to: '2026-04-30' }, 'Asia/Manila');
  const paid = new Date('2026-03-31T23:30:00Z');
  const hit = buckets(range.start, range.end, 'month', 'Asia/Manila').find((b) => b.start <= paid && paid < b.end);
  assert.equal(hit.key, '2026-04-01');
  const utc = buckets(new Date('2026-03-01T00:00:00Z'), new Date('2026-05-01T00:00:00Z'), 'month', 'UTC').find((b) => b.start <= paid && paid < b.end);
  assert.equal(utc.key, '2026-03-01');
});

test('drill paths drop empty values and the Other group', () => {
  assert.equal(drillPath('/clients', { tier: 'strategic', owner: '__other', tag: '' }), '/clients?tier=strategic');
  assert.equal(drillPath('/clients', { tag: null }), '/clients');
});

test('change is a rounded percentage and null without a previous value', () => {
  assert.equal(changeOf(15, 12), 25);
  assert.equal(changeOf(1, 3), -66.7);
  assert.equal(changeOf(5, 0), null);
  assert.equal(changeOf(0, 0), null);
});

test('runQuery itself rejects an unknown time zone, even when the validator is skipped', async () => {
  await assert.rejects(
    runQuery({ role: 'admin', tenantId: 't', userId: 'u' }, { dataset: 'clients', measure: 'count', zone: 'local' }),
    (err) => err.status === 422 && err.message === 'Unknown time zone.',
  );
});
