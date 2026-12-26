import { Country } from '../../shared/models/country.js';
import { City } from '../../shared/models/city.js';
import { District } from '../../shared/models/district.js';
import { Region } from '../../shared/models/region.js';

export async function test_geography() {
  const country = await Country.findOneAndUpdate({ country_code: 'SO' }, { $setOnInsert: {
    unique_id: 'CTR-FIXTURE', name_en: 'Test Country', name_so: 'Dalka Tijaabada', phone_code: '+252', currency: 'USD', timezone: 'Africa/Mogadishu',
  } }, { upsert: true, returnDocument: 'after' });
  const region = await Region.findOneAndUpdate({ country_id: country._id, code: 'FIXTURE' }, { $setOnInsert: {
    unique_id: 'REG-FIXTURE', name_en: 'Test Region', name_so: 'Gobolka Tijaabada',
  } }, { upsert: true, returnDocument: 'after' });
  return { country_id: String(country._id), region_id: String(region._id) };
}

export async function test_district(city_id, name = 'Test District') {
  const { country_id, region_id } = await City.findById(city_id).lean();
  const number = await District.countDocuments() + 1;
  const district = await District.create({ unique_id: 'DST-' + number, country_id, region_id, city_id, name });
  return String(district._id);
}
