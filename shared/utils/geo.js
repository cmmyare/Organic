import polygon_clipping from 'polygon-clipping';

const scale = 1_000_000;
const max_points = 500;
const max_span_degrees = 1;
const overlap_tolerance_m2 = 1;
const meters_per_degree = 111_320;

export function parse_coordinate(value, limit) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^-?\d{1,3}(\.\d{1,15})?$/.test(text.trim())) return null;
  const number = Number(text);
  if (Math.abs(number) > limit) return null;
  return Math.round(number * scale) / scale + 0;
}

// Six decimals become whole micro-degrees, so every side test inside one zone is exact.
function side_of_line(a, b, point) {
  const [ax, ay, bx, by, px, py] = [...a, ...b, ...point].map((value) => Math.round(value * scale));
  return Math.sign((bx - ax) * (py - ay) - (by - ay) * (px - ax));
}

function within_box(a, b, point) {
  return point[0] >= Math.min(a[0], b[0]) && point[0] <= Math.max(a[0], b[0]) &&
    point[1] >= Math.min(a[1], b[1]) && point[1] <= Math.max(a[1], b[1]);
}

function segments_touch(a, b, c, d) {
  const sides = [side_of_line(a, b, c), side_of_line(a, b, d), side_of_line(c, d, a), side_of_line(c, d, b)];
  if (sides[0] * sides[1] < 0 && sides[2] * sides[3] < 0) return true;
  return (sides[0] === 0 && within_box(a, b, c)) || (sides[1] === 0 && within_box(a, b, d)) ||
    (sides[2] === 0 && within_box(c, d, a)) || (sides[3] === 0 && within_box(c, d, b));
}

function signed_area(ring) {
  let area = 0;
  const [origin_x, origin_y] = ring[0];
  for (let index = 0; index < ring.length - 1; index += 1) {
    const [ax, ay] = ring[index];
    const [bx, by] = ring[index + 1];
    area += (ax - origin_x) * (by - origin_y) - (bx - origin_x) * (ay - origin_y);
  }
  return area / 2;
}

export function normalize_boundary(boundary) {
  if (boundary?.type !== 'Polygon' || !Array.isArray(boundary.coordinates) || boundary.coordinates.length !== 1 || !Array.isArray(boundary.coordinates[0])) {
    return { message: 'Draw one delivery area on the map.' };
  }
  const submitted = boundary.coordinates[0];
  if (submitted.length > max_points + 1) return { message: `Use at most ${max_points} boundary points.` };
  if (submitted.length < 4) return { message: 'Draw at least three boundary points.' };
  const points = [];
  for (const point of submitted) {
    if (!Array.isArray(point) || point.length !== 2 || point.some((value) => typeof value !== 'number')) return { message: 'The boundary contains an invalid point.' };
    const longitude = parse_coordinate(point[0], 180);
    const latitude = parse_coordinate(point[1], 90);
    if (longitude === null || latitude === null) return { message: 'The boundary contains an invalid latitude or longitude.' };
    points.push([longitude, latitude]);
  }
  const first = points[0];
  const last = points.pop();
  if (first[0] !== last[0] || first[1] !== last[1]) return { message: 'The boundary must end at its first point.' };
  let ring = points.filter((point, index) => {
    const next = points[(index + 1) % points.length];
    return point[0] !== next[0] || point[1] !== next[1];
  });
  if (ring.length < 3) return { message: 'Draw at least three different boundary points.' };
  const longitudes = ring.map((point) => point[0]);
  const latitudes = ring.map((point) => point[1]);
  if (Math.max(...longitudes) - Math.min(...longitudes) > max_span_degrees || Math.max(...latitudes) - Math.min(...latitudes) > max_span_degrees) {
    return { message: 'The delivery area is too large for one city zone.' };
  }
  for (let index = 0; index < ring.length; index += 1) {
    const before = ring[(index + ring.length - 1) % ring.length];
    const point = ring[index];
    const next = ring[(index + 1) % ring.length];
    if (side_of_line(before, point, next) === 0 && !within_box(before, next, point)) return { message: 'The boundary must not cross or retrace itself.' };
    for (let other = index + 2; other < ring.length; other += 1) {
      if (index === 0 && other === ring.length - 1) continue;
      if (segments_touch(point, next, ring[other], ring[(other + 1) % ring.length])) return { message: 'The boundary must not cross or retrace itself.' };
    }
  }
  const area = signed_area([...ring, ring[0]]);
  if (area === 0) return { message: 'The boundary must enclose an area.' };
  if (area < 0) ring.reverse();
  let start = 0;
  for (const [index, point] of ring.entries()) {
    if (point[0] < ring[start][0] || (point[0] === ring[start][0] && point[1] < ring[start][1])) start = index;
  }
  ring = [...ring.slice(start), ...ring.slice(0, start)];
  return { boundary: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } };
}

// Points on an edge or corner count as inside.
export function boundary_contains(boundary, point) {
  const ring = boundary.coordinates[0];
  let inside = false;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const a = ring[index];
    const b = ring[index + 1];
    const side = side_of_line(a, b, point);
    if (side === 0 && within_box(a, b, point)) return true;
    if ((a[1] > point[1]) !== (b[1] > point[1]) && (side > 0) === (b[1] > a[1])) inside = !inside;
  }
  return inside;
}

export function boundaries_overlap(first, second) {
  let overlap = 0;
  for (const polygon of polygon_clipping.intersection(first.coordinates, second.coordinates)) {
    for (const [index, ring] of polygon.entries()) {
      const area = Math.abs(signed_area(ring)) * meters_per_degree ** 2 * Math.cos(ring[0][1] * Math.PI / 180);
      if (index === 0) overlap += area;
      else overlap -= area;
    }
  }
  return overlap > overlap_tolerance_m2;
}
