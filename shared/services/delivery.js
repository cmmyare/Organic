import { CustomerAddress } from '../models/customer_address.js';
import { DeliveryRoute } from '../models/delivery_route.js';
import { DeliveryZone } from '../models/delivery_zone.js';
import { Warehouse } from '../models/warehouse.js';
import { boundary_contains } from '../utils/geo.js';

const search_margin = 0.01;

// Sets `routes` on each address: the active routes from the districts of the city's active warehouses.
export async function add_address_routes(city_id, addresses) {
  const source_ids = await Warehouse.distinct('district_id', { city_id, is_active: true, district_id: { $ne: null } });
  const routes = await DeliveryRoute.find({ city_id, is_active: true, source_district_id: { $in: source_ids } }).lean();
  for (const address of addresses) {
    address.routes = routes.filter((route) => address.district_id && route.destination_district_id.equals(address.district_id._id));
  }
}

function search_area(points) {
  const longitudes = points.map((point) => point[0]);
  const latitudes = points.map((point) => point[1]);
  const west = Math.max(-180, Math.min(...longitudes) - search_margin);
  const east = Math.min(180, Math.max(...longitudes) + search_margin);
  const south = Math.max(-90, Math.min(...latitudes) - search_margin);
  const north = Math.min(90, Math.max(...latitudes) + search_margin);
  return { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] };
}

// A location on a shared boundary belongs to the zone that was created first.
export async function find_delivery_zone({ city_id, longitude, latitude, session = null }) {
  const zones = await DeliveryZone.find({ city_id, is_active: true, boundary: { $geoIntersects: { $geometry: search_area([[longitude, latitude]]) } } })
    .sort({ created_at: 1, _id: 1 }).session(session).lean();
  return zones.find((zone) => boundary_contains(zone.boundary, [longitude, latitude])) ?? null;
}

export async function refresh_address_zones(zone, session) {
  const addresses = await CustomerAddress.find({ city_id: zone.city_id, $or: [
    { delivery_zone_id: zone._id }, { location: { $geoWithin: { $geometry: search_area(zone.boundary.coordinates[0]) } } },
  ] }).select('location delivery_zone_id').session(session).lean();
  const zones = await DeliveryZone.find({ city_id: zone.city_id, is_active: true }).select('boundary').sort({ created_at: 1, _id: 1 }).session(session).lean();
  const changes = [];
  for (const address of addresses) {
    if (!address.location) continue;
    const delivery_zone_id = zones.find((row) => boundary_contains(row.boundary, address.location.coordinates))?._id ?? null;
    if (String(delivery_zone_id) === String(address.delivery_zone_id)) continue;
    changes.push({ updateOne: { filter: { _id: address._id }, update: { $set: { delivery_zone_id } } } });
  }
  if (changes.length) await CustomerAddress.bulkWrite(changes, { session, timestamps: false });
  return changes.length;
}

export function calculate_delivery_fee(zone, subtotal_cents) {
  if (!Number.isSafeInteger(subtotal_cents) || subtotal_cents < 0) throw new RangeError('subtotal_cents must be a non-negative integer');
  const is_free_delivery = zone.is_free_delivery_enabled === true && subtotal_cents >= zone.free_delivery_minimum_cents;
  let delivery_fee_cents = zone.delivery_fee_cents;
  if (is_free_delivery) delivery_fee_cents = 0;
  return {
    is_minimum_met: subtotal_cents >= zone.minimum_order_amount_cents, minimum_order_amount_cents: zone.minimum_order_amount_cents,
    is_free_delivery, delivery_fee_cents, currency: zone.currency,
  };
}
