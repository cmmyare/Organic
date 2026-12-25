import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate_delivery_fee } from '../../shared/services/delivery.js';
import { boundaries_overlap, boundary_contains, normalize_boundary, parse_coordinate } from '../../shared/utils/geo.js';
import { mask_phone, normalize_phone } from '../../shared/utils/phone.js';

function polygon(...points) {
  return { type: 'Polygon', coordinates: [points] };
}

const square = polygon([45.3, 2.03], [45.32, 2.03], [45.32, 2.05], [45.3, 2.05], [45.3, 2.03]);

test('coordinates must be finite decimal degrees in range', () => {
  assert.equal(parse_coordinate('2.0469341234', 90), 2.046934);
  assert.equal(parse_coordinate(-45.5, 180), -45.5);
  for (const value of ['', ' ', 'abc', '1e2', 'NaN', 'Infinity', NaN, Infinity, null, undefined, [], {}, '90.1', '-91']) assert.equal(parse_coordinate(value, 90), null);
});

test('boundaries are normalized to one closed counterclockwise ring with a fixed start', () => {
  const clockwise = polygon([45.32, 2.05], [45.32, 2.03], [45.3, 2.03], [45.3, 2.05], [45.32, 2.05]);
  assert.deepEqual(normalize_boundary(clockwise).boundary, square);
  assert.deepEqual(normalize_boundary(square).boundary, square);
  const repeated = polygon([45.3, 2.03], [45.3, 2.03], [45.32, 2.03], [45.32, 2.05], [45.3, 2.05], [45.3, 2.03]);
  assert.deepEqual(normalize_boundary(repeated).boundary, square);
});

test('invalid boundaries are rejected', () => {
  const many = Array.from({ length: 501 }, (_, index) => [45.3 + Math.cos(index / 501 * 2 * Math.PI) / 100, 2 + Math.sin(index / 501 * 2 * Math.PI) / 100]);
  for (const boundary of [
    null, {}, { type: 'Point', coordinates: [45, 2] }, { type: 'Polygon', coordinates: [] }, polygon(), { type: 'Polygon', coordinates: [square.coordinates[0], square.coordinates[0]] },
    polygon([45.3, 2.03], [45.32, 2.03], [45.3, 2.03]), polygon([45.3, 2.03], [45.32, 2.03], [45.32, 2.05], [45.3, 2.05]),
    polygon([45.3, 2.03], [45.32, 2.05], [45.32, 2.03], [45.3, 2.05], [45.3, 2.03]), polygon([45.3, 2.03], [45.31, 2.03], [45.32, 2.03], [45.3, 2.03]),
    polygon([45.3, 92], [45.32, 2.03], [45.32, 2.05], [45.3, 92]), polygon([181, 2], [45.32, 2.03], [45.32, 2.05], [181, 2]),
    polygon(['45.3', 2.03], [45.32, 2.03], [45.32, 2.05], ['45.3', 2.03]), polygon([45.3, 2.03, 1], [45.32, 2.03], [45.32, 2.05], [45.3, 2.03, 1]),
    polygon([44, 1], [46, 1], [46, 3], [44, 3], [44, 1]), polygon(...many, many[0]),
    polygon([45.3, 2.03], [45.32, 2.03], [45.32, 2.05], [45.31, 2.03], [45.3, 2.05], [45.3, 2.03]),
  ]) assert.ok(normalize_boundary(boundary).message, JSON.stringify(boundary)?.slice(0, 120));
});

test('containment includes edges and corners, and handles concave areas', () => {
  for (const point of [[45.31, 2.04], [45.3, 2.04], [45.32, 2.05], [45.31, 2.03]]) assert.equal(boundary_contains(square, point), true);
  for (const point of [[45.299999, 2.04], [45.33, 2.04], [45.31, 2.050001], [-134.69, 2.04]]) assert.equal(boundary_contains(square, point), false);
  const concave = normalize_boundary(polygon([45, 2], [45.04, 2], [45.04, 2.04], [45.02, 2.01], [45, 2.04], [45, 2])).boundary;
  assert.equal(boundary_contains(concave, [45.02, 2.03]), false);
  assert.equal(boundary_contains(concave, [45.002, 2.03]), true);
});

test('shared edges are allowed and overlapping areas are not', () => {
  assert.equal(boundaries_overlap(square, polygon([45.32, 2.03], [45.34, 2.03], [45.34, 2.05], [45.32, 2.05], [45.32, 2.03])), false);
  assert.equal(boundaries_overlap(square, polygon([45.32, 2.05], [45.34, 2.05], [45.34, 2.07], [45.32, 2.05])), false);
  assert.equal(boundaries_overlap(square, polygon([45.3199, 2.03], [45.34, 2.03], [45.34, 2.05], [45.3199, 2.05], [45.3199, 2.03])), true);
  assert.equal(boundaries_overlap(square, polygon([45.309, 2.039], [45.311, 2.039], [45.311, 2.041], [45.309, 2.039])), true);
  assert.equal(boundaries_overlap(square, square), true);
});

test('delivery fee uses integer cents, the minimum order and an enabled free threshold', () => {
  const zone = { delivery_fee_cents: 100, minimum_order_amount_cents: 500, is_free_delivery_enabled: true, free_delivery_minimum_cents: 2000, currency: 'USD' };
  for (const [subtotal, is_minimum_met, is_free_delivery, fee] of [[300, false, false, 100], [499, false, false, 100], [500, true, false, 100], [1200, true, false, 100],
    [1999, true, false, 100], [2000, true, true, 0], [2500, true, true, 0]]) {
    const price = calculate_delivery_fee(zone, subtotal);
    assert.deepEqual([price.is_minimum_met, price.is_free_delivery, price.delivery_fee_cents], [is_minimum_met, is_free_delivery, fee], String(subtotal));
  }
  assert.equal(calculate_delivery_fee({ ...zone, is_free_delivery_enabled: false }, 5000).delivery_fee_cents, 100);
  assert.equal(calculate_delivery_fee({ ...zone, is_free_delivery_enabled: false, free_delivery_minimum_cents: null }, 5000).is_free_delivery, false);
  for (const subtotal of [-1, 1.5, NaN, '100']) assert.throws(() => calculate_delivery_fee(zone, subtotal), RangeError);
});

test('phones normalize with the configured country code and stay international', () => {
  for (const value of ['0610000101', '610000101', '+252 61 000 0101', '252610000101', '00252610000101', '(061) 000-0101']) {
    assert.equal(normalize_phone(value, '+252').normalized_phone, '+252610000101', value);
  }
  assert.deepEqual(normalize_phone('0712345678', '+254'), { phone: '+254 712 345678', phone_country_code: '+254', normalized_phone: '+254712345678' });
  assert.equal(normalize_phone('+254712345678', '+252').phone_country_code, '+254');
  for (const value of ['', '12', '+252999', '06100001011111', 'abc', '0610000101 ext 5', null, 610000101]) assert.equal(normalize_phone(value, '+252'), null);
  assert.equal(mask_phone('+252610000101'), '+252•••••••01');
  assert.equal(mask_phone(null), null);
});
