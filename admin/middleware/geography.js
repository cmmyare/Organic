import mongoose from 'mongoose';
import { Country } from '../../shared/models/country.js';
import { Region } from '../../shared/models/region.js';

export async function geography_options(active_only = false) {
  const filter = {};
  if (active_only) filter.is_active = true;
  const [countries, regions] = await Promise.all([
    Country.find(filter).select('name_en').sort('name_en').lean(),
    Region.find(filter).select('name_en country_id').sort('name_en').lean(),
  ]);
  return { countries, regions };
}

export function geography_filter(input, filter, aggregate = false) {
  const filters = { country_id: '', region_id: '' };
  for (const field of Object.keys(filters)) {
    const id = input[field];
    if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id)) continue;
    filters[field] = id;
    filter[field] = aggregate ? new mongoose.Types.ObjectId(id) : id;
  }
  return filters;
}
