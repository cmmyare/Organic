import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

// Local numbers use the country's configured calling code. Numbers with + or 00 keep their own country.
export function normalize_phone(value, phone_code) {
  if (typeof value !== 'string' || value.length > 30) return null;
  const text = value.trim().replace(/^00/, '+');
  if (!/^\+?[\d\s().-]+$/.test(text)) return null;
  const parsed = parsePhoneNumberFromString(text, { defaultCallingCode: phone_code.slice(1), extract: false });
  if (!parsed?.isValid()) return null;
  return { phone: parsed.formatInternational(), phone_country_code: '+' + parsed.countryCallingCode, normalized_phone: parsed.number };
}

export function mask_phone(value) {
  if (!value) return null;
  return value.slice(0, 4) + '•'.repeat(Math.max(0, value.length - 6)) + value.slice(-2);
}
