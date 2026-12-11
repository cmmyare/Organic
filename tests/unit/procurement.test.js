import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate_purchase_charges, parse_scaled_decimal } from '../../shared/services/procurement.js';

const base = {
  _id: 'charge', code: 'DISCOUNT', name: 'Discount', calculation_type: 2, operation: 1,
  default_amount_cents: 0, default_percentage_bps: 200, is_required: false, allow_override: true,
};

test('scaled decimal parsing preserves exact integer units and safe cents', () => {
  assert.equal(parse_scaled_decimal('0.5', 1000, 9), 500);
  assert.equal(parse_scaled_decimal('1.5', 1000, 9), 1500);
  assert.equal(parse_scaled_decimal('0.1', 1), null);
  assert.equal(parse_scaled_decimal('0.0009', 1000, 9), null);
  assert.equal(parse_scaled_decimal('90071992547409.91', 100), Number.MAX_SAFE_INTEGER);
  assert.equal(parse_scaled_decimal('90071992547409.92', 100), null);
  assert.equal(parse_scaled_decimal('1e2', 100), null);
  assert.equal(parse_scaled_decimal([1], 100), null);
});

test('percentage charges use the item subtotal, round half up and reject excessive deductions', () => {
  const percent = { ...base, default_percentage_bps: 5000 };
  assert.equal(calculate_purchase_charges([percent], [], 3, true).total_deductions_cents, 2);
  assert.equal(calculate_purchase_charges([base], [], 14000, true).total_amount_cents, 13720);
  assert.equal(calculate_purchase_charges([{ ...base, operation: 0, default_percentage_bps: 15000 }], [], 10, true).total_amount_cents, 25);
  assert.match(calculate_purchase_charges([{ ...base, default_percentage_bps: 20000 }], [], Number.MAX_SAFE_INTEGER, true).message, /too large/);
  const result = calculate_purchase_charges([{ ...base, calculation_type: 1, default_amount_cents: 250 }], [], 200, true);
  assert.match(result.message, /Deductions cannot exceed/);
});

test('charge overrides and required manual values are enforced', () => {
  const input = [{ charge_id: 'charge', value: 500 }];
  assert.match(calculate_purchase_charges([base], input, 1000, false).message, /override/);
  assert.equal(calculate_purchase_charges([base], input, 1000, true).total_amount_cents, 950);
  const manual = { ...base, calculation_type: 0, operation: 0, is_required: true };
  assert.match(calculate_purchase_charges([manual], [], 1000, true).message, /Enter the amount/);
  assert.equal(calculate_purchase_charges([manual], [{ charge_id: 'charge', value: 0 }], 1000, false).total_amount_cents, 1000);
});

