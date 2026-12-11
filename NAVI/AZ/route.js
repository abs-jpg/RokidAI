const RAD = Math.PI / 180;
const EARTH_RADIUS = 6371008.8;

export function toLocal(coords, origin) {
  return {
    x: (coords.longitude - origin.longitude) * RAD * EARTH_RADIUS * Math.cos(origin.latitude * RAD),
    y: 0,
    z: (coords.latitude - origin.latitude) * RAD * EARTH_RADIUS
  };
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function interpolate(a, b, fraction) {
  return {
    x: a.x + (b.x - a.x) * fraction,
    y: a.y + (b.y - a.y) * fraction,
    z: a.z + (b.z - a.z) * fraction
  };
}

export function snapToPath(site, position) {
  let closest = null;
  for (const [from, to] of site.edges) {
    const a = site.nodes[from];
    const b = site.nodes[to];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lengthSquared = dx * dx + dz * dz;
    if (lengthSquared === 0) continue;
    const fraction = Math.max(0, Math.min(1,
      ((position.x - a.x) * dx + (position.z - a.z) * dz) / lengthSquared));
    const point = interpolate(a, b, fraction);
    const offset = Math.hypot(position.x - point.x, position.z - point.z);
    if (!closest || offset < closest.offset) closest = { from, to, point, offset };
  }
  return closest;
}

export function planRoute(site, start, destination) {
  if (!start || !destination) return null;
  const { nodes, edges } = site;
  const end = typeof destination === 'string' ? { from: destination, to: destination, point: nodes[destination] } : destination;
  if (!end.point || !nodes[end.from] || !nodes[end.to]) return null;
  if ((start.from === end.from && start.to === end.to) || (start.from === end.to && start.to === end.from)) {
    return { points: [start.point, end.point], meters: distance(start.point, end.point) };
  }
  const distances = new Map([
    [start.from, distance(start.point, nodes[start.from])],
    [start.to, distance(start.point, nodes[start.to])]
  ]);
  const parents = new Map();
  const neighbors = new Map();
  for (const [from, to] of edges) {
    if (!neighbors.has(from)) neighbors.set(from, []);
    if (!neighbors.has(to)) neighbors.set(to, []);
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }
  const pending = new Set(Object.keys(nodes));
  while (pending.size) {
    let current;
    let shortest = Infinity;
    for (const candidate of pending) {
      const known = distances.get(candidate) ?? Infinity;
      if (known < shortest) {
        shortest = known;
        current = candidate;
      }
    }
    if (!current) break;
    pending.delete(current);
    if (!pending.has(end.from) && !pending.has(end.to)) break;
    for (const next of neighbors.get(current) ?? []) {
      if (!pending.has(next)) continue;
      const cost = shortest + distance(nodes[current], nodes[next]);
      if (cost >= (distances.get(next) ?? Infinity)) continue;
      distances.set(next, cost);
      parents.set(next, current);
    }
  }
  const total = id => (distances.get(id) ?? Infinity) + distance(nodes[id], end.point);
  const nearest = total(end.from) <= total(end.to) ? end.from : end.to;
  const meters = total(nearest);
  if (!Number.isFinite(meters)) return null;
  const points = [];
  for (let id = nearest; id; id = parents.get(id)) points.unshift(nodes[id]);
  return { points: [start.point, ...points, end.point], meters };
}

export function pointAlongRoute(route, meters) {
  const { points } = route;
  for (let index = 1; index < points.length; index++) {
    const length = distance(points[index - 1], points[index]);
    if (length > 0 && meters < length) {
      return interpolate(points[index - 1], points[index], meters / length);
    }
    meters -= length;
  }
  return points[points.length - 1];
}

export function headingBetween(a, b) {
  return Math.atan2(b.x - a.x, b.z - a.z);
}

export function poseFromQuaternion(quaternion, forwardAxis) {
  if (!Array.isArray(quaternion) || quaternion.length !== 4 || !quaternion.every(Number.isFinite)) return null;
  const magnitude = Math.hypot(...quaternion);
  if (!magnitude) return null;
  const [x, y, z, w] = quaternion.map(value => value / magnitude);
  // Device orientation matrix in east, north, up coordinates.
  const right = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  const forwardY = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  const forwardZ = [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))];
  const axis = forwardAxis ?? (Math.abs(forwardY[2]) <= Math.abs(forwardZ[2]) ? 'y' : '-z');
  const [east, north, up] = axis === 'y' ? forwardY : forwardZ;
  const heading = Math.atan2(east, north);
  const pitch = Math.atan2(up, Math.hypot(east, north));
  const roll = Math.atan2(right[2], right[0] * Math.cos(heading) - right[1] * Math.sin(heading));
  return { heading, pitch, roll, axis };
}
