import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { buckets, resolveRange } from '../services/reports/range.js';
import { configSchema, dashboardSchema, dashboardUpdateSchema, noteSchema, overviewSchema, querySchema, runSchema } from '../validators/reports.validators.js';
import { drillDays, drillPath, pickFrom } from '../services/reports/drill.js';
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

test('drill days narrow to the time bucket, clipped to the range', () => {
  const query = { range: { from: '2026-11-04', to: '2026-12-10' }, interval: 'month', zone: 'Asia/Manila' };
  assert.deepEqual(drillDays(query), ['2026-11-04', '2026-12-10']);
  assert.deepEqual(drillDays(query, '2026-11-01'), ['2026-11-04', '2026-11-30']);
  assert.deepEqual(drillDays(query, '2026-12-01'), ['2026-12-01', '2026-12-10']);
});

test('a group with no value is not the same as no filter', () => {
  const pick = pickFrom({ owner: null, stage: 'won' }, { filters: { owner: 'x', client: 'c' } });
  assert.deepEqual([pick('owner'), pick('stage'), pick('client'), pick('source')], ['~none', 'won', 'c', undefined]);
});

test('drill paths drop empty values, and say when a figure is the Other group', () => {
  assert.equal(drillPath('/clients', { tier: 'strategic', owner: '__other', tag: '' }), '/clients?tier=strategic&miss=group');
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

// ---- A1: a custom range is the calendar days people chose ----
const stored = (day) => `${day}T00:00:00.000Z`; // how ranges were kept before: the same day written as an instant
for (const zone of ['America/New_York', 'Asia/Manila', 'UTC']) {
  test(`a custom range keeps its calendar days in ${zone}, also when it was stored in the long form`, () => {
    const first = DateTime.fromISO('2026-11-04', { zone }).toJSDate();
    const last = DateTime.fromISO('2026-11-07', { zone }).toJSDate(); // exclusive
    for (const range of [{ from: '2026-11-04', to: '2026-11-06' }, { from: stored('2026-11-04'), to: stored('2026-11-06') }, { from: new Date(stored('2026-11-04')), to: new Date(stored('2026-11-06')) }]) {
      const got = resolveRange(range, zone);
      assert.equal(got.start.toISOString(), first.toISOString());
      assert.equal(got.end.toISOString(), last.toISOString());
      assert.equal(got.label, 'Nov 4 – Nov 6, 2026');
      assert.deepEqual(buckets(got.start, got.end, 'day', zone).map((b) => b.key), ['2026-11-04', '2026-11-05', '2026-11-06']);
      assert.deepEqual(drillDays({ range, zone }), ['2026-11-04', '2026-11-06']);
    }
  });
}

test('the validators hand a day on as it was typed, and cut an older long form to its day', () => {
  const ok = (schema, value) => { const out = schema.validate(value); assert.equal(out.error, undefined, out.error?.message); return out.value; };
  const base = { dataset: 'clients', measure: 'count' };
  for (const [from, to] of [['2026-11-04', '2026-11-06'], [stored('2026-11-04'), stored('2026-11-06')]]) {
    const range = { from: '2026-11-04', to: '2026-11-06' };
    assert.deepEqual(ok(querySchema, { ...base, range: { from, to } }).range, range);
    assert.deepEqual(ok(configSchema, { ...base, range: { from, to } }).range, range);
    assert.deepEqual(ok(runSchema, { range: { from, to } }).range, range);
    assert.deepEqual(ok(dashboardSchema, { name: 'D', range: { from, to } }).range, range);
    assert.deepEqual(ok(dashboardUpdateSchema, { range: { from, to } }).range, range);
    const flat = ok(overviewSchema, { from, to });
    assert.deepEqual([flat.from, flat.to], ['2026-11-04', '2026-11-06']);
    assert.equal(ok(noteSchema, { date: from, text: 'x' }).date, '2026-11-04');
  }
  for (const bad of ['2026-02-30', '04/11/2026', 'soon', '2026-11', '']) {
    assert.ok(querySchema.validate({ ...base, range: { from: bad, to: '2026-11-06' } }).error, bad);
    assert.ok(noteSchema.validate({ date: bad, text: 'x' }).error, bad);
  }
});
