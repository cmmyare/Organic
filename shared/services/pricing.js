import { City } from '../models/city.js';
import { ProductPrice } from '../models/product_price.js';

export const price_types = ['RETAIL', 'WHOLESALE'];

export async function get_current_prices(product_ids, at = new Date(), city_id = undefined, session = null) {
  if (!product_ids.length) return {};
  if (city_id === undefined) city_id = (await City.findOne({ is_active: true }).sort({ name_en: 1, _id: 1 }).select('_id').lean())?._id;
  if (!city_id) return {};
  const rows = await ProductPrice.find({
    product_id: { $in: product_ids }, city_id,
    effective_from: { $lte: at },
    $or: [{ effective_to: null }, { effective_to: { $gt: at } }],
  }).select('product_id price_type amount_cents currency effective_from').session(session).lean();

  const prices = {};
  for (const row of rows) {
    prices[String(row.product_id)] ??= {};
    prices[String(row.product_id)][row.price_type] = row;
  }
  return prices;
}

// Money rule: qty_base × price per selling unit ÷ base units per selling unit, rounded once, half up, to a whole cent.
export function calculate_line_total_cents(qty_base, price_cents, conversion_factor) {
  if (!Number.isSafeInteger(qty_base) || qty_base < 0) throw new RangeError('qty_base must be a non-negative integer');
  if (!Number.isSafeInteger(price_cents) || price_cents < 0) throw new RangeError('price_cents must be a non-negative integer');
  if (!Number.isSafeInteger(conversion_factor) || conversion_factor < 1) throw new RangeError('conversion_factor must be a positive integer');

  const numerator = BigInt(qty_base) * BigInt(price_cents);
  const denominator = BigInt(conversion_factor);
  const total = (numerator * 2n + denominator) / (denominator * 2n);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('line total is too large');
  return Number(total);
}
