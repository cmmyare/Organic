import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate_line_total_cents } from '../../shared/services/pricing.js';
import { business_time_to_utc, utc_to_business_input } from '../../shared/utils/business_time.js';

test('line totals use integer cents and base quantities', () => {
  assert.equal(calculate_line_total_cents(3, 50, 1), 150, 'Mango: 3 pieces x 50 cents');
  assert.equal(calculate_line_total_cents(5, 50, 1), 250, 'Mango: 5 pieces x 50 cents');
  assert.equal(calculate_line_total_cents(1500, 100, 1000), 150, 'Potato: 1500 g x 100 cents per kg');
  assert.equal(calculate_line_total_cents(500, 100, 1000), 50, 'Potato: 500 g x 100 cents per kg');
  assert.equal(calculate_line_total_cents(2500, 120, 1000), 300, 'Onion: 2500 g x 120 cents per kg');
  assert.equal(calculate_line_total_cents(24, 300, 12), 600, 'a 12-piece selling unit');
});

test('line totals round once, half up, to the nearest cent', () => {
  assert.equal(calculate_line_total_cents(250, 99, 1000), 25, '24.75 cents -> 25');
  assert.equal(calculate_line_total_cents(5, 1, 10), 1, '0.5 cent -> 1');
  assert.equal(calculate_line_total_cents(4, 1, 10), 0, '0.4 cent -> 0');
  assert.equal(calculate_line_total_cents(333, 1, 1000), 0);
  assert.equal(calculate_line_total_cents(100_000_000, 99_999_999, 1000), 9_999_999_900_000, 'no floating point drift on large values');
});

test('line totals reject fractional or negative inputs', () => {
  assert.throws(() => calculate_line_total_cents(1.5, 50, 1), RangeError);
  assert.throws(() => calculate_line_total_cents(1, 0.5, 1), RangeError);
  assert.throws(() => calculate_line_total_cents(-1, 50, 1), RangeError);
  assert.throws(() => calculate_line_total_cents(1, 50, 0), RangeError);
});

test('business dates and times are read in the business time zone', () => {
  assert.equal(business_time_to_utc('2026-12-09', 'Africa/Mogadishu').toISOString(), '2026-12-08T21:00:00.000Z');
  assert.equal(business_time_to_utc('2026-12-09T08:30', 'Africa/Mogadishu').toISOString(), '2026-12-09T05:30:00.000Z');
  assert.equal(business_time_to_utc('2026-12-09T08:30', 'UTC').toISOString(), '2026-12-09T08:30:00.000Z');
  assert.equal(business_time_to_utc('2026-02-30', 'Africa/Mogadishu'), null, 'impossible date');
  assert.equal(business_time_to_utc('09/12/2026', 'Africa/Mogadishu'), null, 'wrong format');
  assert.equal(business_time_to_utc('', 'Africa/Mogadishu'), null);
  assert.equal(utc_to_business_input(new Date('2026-12-09T05:30:00Z'), 'Africa/Mogadishu'), '2026-12-09T08:30');
});
