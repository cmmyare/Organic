import { calculate_line_total_cents } from './pricing.js';

// Parse decimal form inputs exactly. A quantity must represent a whole number of base units.
export function parse_scaled_decimal(value, factor, places = 2) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = new RegExp(`^(\\d{1,16})(?:\\.(\\d{1,${places}}))?$`).exec(String(value ?? '').trim());
  if (!match || !Number.isSafeInteger(factor) || factor < 1) return null;
  const fraction = match[2] || '';
  const scale = 10n ** BigInt(fraction.length);
  const numerator = BigInt(match[1] + fraction) * BigInt(factor);
  const result = numerator / scale;
  if (numerator % scale !== 0n || result > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(result);
}

export function calculate_purchase_charges(configurations, submitted, subtotal_cents, can_override, preserved_overrides = new Map()) {
  const supplied = new Map();
  for (const entry of submitted) {
    if (!entry || typeof entry.charge_id !== 'string' || supplied.has(entry.charge_id)) {
      return { message: 'Each charge may be submitted only once.' };
    }
    supplied.set(entry.charge_id, entry.value);
  }

  const charges = [];
  let additions = 0n;
  let deductions = 0n;
  for (const config of configurations) {
    const charge_id = String(config._id);
    const uses_percentage = config.calculation_type === 2;
    const default_value = uses_percentage ? config.default_percentage_bps : config.default_amount_cents;
    const entered_value = supplied.get(charge_id);
    supplied.delete(charge_id);
    if (config.calculation_type === 0 && config.is_required && entered_value === undefined) {
      return { message: `Enter the amount for ${config.name}.` };
    }
    if (entered_value !== undefined) {
      if (!Number.isSafeInteger(entered_value) || entered_value < 0) {
        return { message: `Enter a valid amount for ${config.name}.` };
      }
      if (config.calculation_type !== 0 && (!config.allow_override || (!can_override && preserved_overrides.get(charge_id) !== entered_value))) {
        return { message: `An override is not permitted for ${config.name}.` };
      }
    }
    const applied_value = entered_value ?? default_value;
    let applied_amount_cents = applied_value;
    if (uses_percentage) {
      try {
        applied_amount_cents = calculate_line_total_cents(subtotal_cents, applied_value, 10000);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return { message: 'The purchase charge is too large.' };
      }
    }
    if (config.operation === 0) additions += BigInt(applied_amount_cents);
    else deductions += BigInt(applied_amount_cents);
    charges.push({
      charge_id, charge_code: config.code, charge_name: config.name, operation: config.operation, calculation_type: config.calculation_type,
      configured_amount_cents: config.default_amount_cents, applied_amount_cents, entered_value,
      ...(uses_percentage ? { configured_percentage_bps: default_value, percentage_bps: applied_value, calculation_base_cents: subtotal_cents } : {}),
    });
  }
  if (supplied.size) return { configuration_changed: true, message: 'City charges changed. Reload the settings and review the purchase.' };
  const total = BigInt(subtotal_cents) + additions - deductions;
  if (total < 0n) return { message: 'Deductions cannot exceed the subtotal plus additions.' };
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (additions > max || deductions > max || total > max) return { message: 'The purchase total is too large.' };
  return { charges, total_additions_cents: Number(additions), total_deductions_cents: Number(deductions), total_amount_cents: Number(total) };
}

