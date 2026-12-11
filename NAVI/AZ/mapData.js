import { snapToPath, toLocal } from './route.js';

export const MAP_ENDPOINT = 'https://maps.vk.com/osm/tools/overpass/api/interpreter';
export const MAP_REFRESH_METERS = 120;
const LATITUDE_RADIUS = 0.0025;
const MAP_TIMEOUT = 22000;
const PATH_CONTEXT = 'footway|pedestrian|path|steps|living_street|residential|service|unclassified|tertiary|secondary|primary|cycleway|track';

export function mapArea(coords) {
  const latitude = Math.round(coords.latitude * 1000) / 1000;
  const longitude = Math.round(coords.longitude * 1000) / 1000;
  const longitudeRadius = LATITUDE_RADIUS / Math.max(0.15, Math.cos(latitude * Math.PI / 180));
  const bounds = [
    Math.max(-90, latitude - LATITUDE_RADIUS), Math.max(-180, longitude - longitudeRadius),
    Math.min(90, latitude + LATITUDE_RADIUS), Math.min(180, longitude + longitudeRadius)
  ].map(value => value.toFixed(5)).join(',');
  return { latitude, longitude, bounds };
}

export function mapRequestBody(bounds) {
  const selectors = [
    'way["building"]', 'relation["type"="multipolygon"]["building"]',
    'way["building:part"]', 'relation["type"="multipolygon"]["building:part"]', 'node["entrance"]',
    'nwr["highway"="bus_stop"]', 'nwr["amenity"="bus_station"]',
    'nwr["public_transport"~"^(platform|station)$"]["bus"="yes"]',
    'nwr["railway"="station"]["station"="subway"]',
    'nwr["public_transport"~"^(platform|station)$"]["subway"="yes"]',
    'nwr["railway"="platform"]["subway"="yes"]',
    'way["highway"~"^(' + PATH_CONTEXT + ')$"]'
  ];
  const query = '[out:json][timeout:16][bbox:' + bounds + '];'
    + 'node["railway"="subway_entrance"]->.doors;'
    + '(.doors;rel(bn.doors)["public_transport"="stop_area"];' + selectors.join(';') + ';);out geom;';
  return 'data=' + encodeURIComponent(query);
}

export async function fetchMap(coords, controller) {
  const area = mapArea(coords);
  const timeout = setTimeout(() => controller.abort(), MAP_TIMEOUT);
  try {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: mapRequestBody(area.bounds),
      signal: controller.signal
    };
    let response = await fetch(MAP_ENDPOINT, options);
    if ([502, 503, 504].includes(response.status)) {
      await new Promise(resolve => setTimeout(resolve, 850));
      if (!controller.signal.aborted) response = await fetch(MAP_ENDPOINT, options);
    }
    if (!response.ok) throw new Error('地图服务响应 ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.elements) || data.remark) throw new Error('附近地图暂不可用');
    const site = buildMapScene(data.elements, area, coords);
    if (!site.buildings.length && !site.markers.length && !site.paths.length) {
      throw new Error('附近暂无建筑、站点或道路数据');
    }
    return site;
  } finally {
    clearTimeout(timeout);
  }
}

const hasGeometry = point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
const key = point => point.lat + ',' + point.lon;
const elementId = item => item.type + '/' + item.id;
const nameOf = tags => tags['name:zh-Hans'] || tags['name:zh'] || tags.name || tags['name:en'];
const walkableRoad = /^(footway|pedestrian|path|steps|living_street|residential|service|unclassified|track)$/;
const restricted = /^(no|private|customers|permit|use_sidepath)$/;
const walkableFoot = /^(yes|designated|permissive)$/;
const sidewalk = /^(yes|both|left|right)$/;

function ring(points) {
  if (points?.length < 4 || !points?.every(hasGeometry) || key(points[0]) !== key(points[points.length - 1])) {
    return null;
  }
  return points.slice(0, -1);
}

function joinRings(members) {
  const pending = members.map(member => member.geometry).filter(points => points?.length >= 2 && points.every(hasGeometry));
  const rings = [];
  while (pending.length) {
    let points = pending.shift();
    while (key(points[0]) !== key(points[points.length - 1])) {
      const end = key(points[points.length - 1]);
      const index = pending.findIndex(part => key(part[0]) === end || key(part[part.length - 1]) === end);
      if (index < 0) break;
      const [part] = pending.splice(index, 1);
      const ordered = key(part[0]) === end ? part : [...part].reverse();
      points = points.concat(ordered.slice(1));
    }
    const closed = ring(points);
    if (closed) rings.push(closed);
  }
  return rings;
}

function footprint(item, local) {
  if (item.type === 'way') {
    const outline = ring(item.geometry);
    return outline ? [outline.map(local)] : [];
  }
  if (item.type !== 'relation' || !item.members) return [];
  const sides = item.members.filter(member => member.type === 'way');
  const outside = joinRings(sides.filter(member => member.role === 'outer' || !member.role)).map(part => part.map(local));
  if (!outside.length) return [];
  const inside = joinRings(sides.filter(member => member.role === 'inner')).map(part => part.map(local));
  return [...outside, ...inside];
}

function dimensions(tags) {
  const meters = value => {
    const match = /^(\d+(?:\.\d+)?)\s*(m|ft|')?$/.exec(String(value ?? '').trim());
    return match ? Number(match[1]) * (match[2] && match[2] !== 'm' ? 0.3048 : 1) : 0;
  };
  const top = meters(tags.height) || meters(tags['building:levels']) * 3;
  const base = meters(tags.min_height) || meters(tags['building:min_level']) * 3;
  const fallback = tags.building === 'yes' || tags.building === 'commercial' ? 8 : 5;
  return { base, height: top > base ? top - base : fallback };
}

function addressOf(tags) {
  const street = tags['addr:street'] || tags['addr:place'];
  const number = tags['addr:housenumber'];
  return tags['addr:full'] || (street && number ? street + ' ' + number : street || '');
}

function transitKind(tags) {
  if (tags.railway === 'subway_entrance') return 'subwayEntrance';
  if ((tags.railway === 'station' && tags.station === 'subway')
    || (tags.subway === 'yes' && ['station', 'platform'].includes(tags.public_transport || tags.railway))) return 'subway';
  if (tags.highway === 'bus_stop' || tags.amenity === 'bus_station'
    || (tags.bus === 'yes' && ['platform', 'station'].includes(tags.public_transport))) return 'bus';
  return null;
}

function pointBounds(points) {
  const bounds = { left: Infinity, right: -Infinity, south: Infinity, north: -Infinity };
  for (const { x, z } of points) {
    bounds.left = Math.min(bounds.left, x);
    bounds.right = Math.max(bounds.right, x);
    bounds.south = Math.min(bounds.south, z);
    bounds.north = Math.max(bounds.north, z);
  }
  return bounds;
}

function closest(from, options, limit, at = item => item.center) {
  let match = null;
  for (const item of options) {
    const point = at(item);
    const distance = Math.hypot(from.x - point.x, from.z - point.z);
    if (distance <= limit) {
      match = item;
      limit = distance;
    }
  }
  return match;
}

function outlineDistance(point, rings) {
  let nearest = Infinity;
  for (const outline of rings) {
    for (let index = 0; index < outline.length; index++) {
      const a = outline[index];
      const b = outline[(index + 1) % outline.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = dx * dx + dz * dz;
      if (!length) continue;
      const factor = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / length));
      nearest = Math.min(nearest, Math.hypot(point.x - a.x - factor * dx, point.z - a.z - factor * dz));
    }
  }
  return nearest;
}

function addPath(site, item, local) {
  const tags = item.tags;
  if (item.type !== 'way' || !tags.highway || !item.geometry || !item.nodes) return;
  if (tags.area === 'yes' || tags.indoor === 'yes' || tags.location === 'underground'
    || Number(tags.level) < 0 || tags.tunnel === 'yes') return;
  const canWalk = !restricted.test(tags.foot || '')
    && (!restricted.test(tags.access || '') || walkableFoot.test(tags.foot || ''))
    && (walkableRoad.test(tags.highway) || walkableFoot.test(tags.foot || '') || sidewalk.test(tags.sidewalk || ''));
  const road = /^(residential|service|unclassified|tertiary|secondary|primary|living_street)$/.test(tags.highway);
  for (let index = 1; index < item.geometry.length; index++) {
    const a = item.geometry[index - 1];
    const b = item.geometry[index];
    const from = String(item.nodes[index - 1]);
    const to = String(item.nodes[index]);
    if (!hasGeometry(a) || !hasGeometry(b) || from === to) continue;
    const first = local(a);
    const last = local(b);
    if ([first, last].some(point => Math.abs(point.x) <= 450 && Math.abs(point.z) <= 450)) {
      site.paths.push({ from: first, to: last, road });
      if (!canWalk) continue;
      site.nodes[from] = first;
      site.nodes[to] = last;
      site.edges.push([from, to]);
    }
  }
}

export function buildMapScene(elements, origin, startCoords, demo = false) {
  const local = point => toLocal({ latitude: point.lat, longitude: point.lon }, origin);
  const site = {
    origin, demo, start: toLocal(startCoords, origin), buildings: [], markers: [], paths: [],
    nodes: {}, edges: [], places: []
  };
  const entrances = [];
  const polygonMembers = new Set();
  for (const item of elements) {
    if (item.type !== 'relation' || !(item.tags?.building || item.tags?.['building:part'])) continue;
    if (!footprint(item, local).length) continue;
    for (const member of item.members) {
      if (member.type === 'way' && member.role !== 'inner') polygonMembers.add(member.ref);
    }
  }

  for (const item of elements) {
    const tags = item.tags ?? {};
    const id = elementId(item);
    const name = nameOf(tags);
    const address = addressOf(tags);
    const kind = transitKind(tags);
    const building = tags.building !== 'no' && (tags.building || tags['building:part']);
    const rings = (building || kind) ? footprint(item, local) : [];
    const points = rings.flat();
    if (points.length === 0 && kind && item.geometry) points.push(...item.geometry.filter(hasGeometry).map(local));
    const bounds = points.length ? pointBounds(points) : null;
    const center = hasGeometry(item) ? local(item) : bounds
      ? { x: (bounds.left + bounds.right) / 2, y: 0, z: (bounds.south + bounds.north) / 2 } : null;

    if (building && rings.length && (item.type !== 'way' || !polygonMembers.has(item.id) || name)) {
      site.buildings.push({ id, name, address, center, rings, bounds, kind: 'building', ...dimensions(tags) });
    }
    if (kind && center) {
      const geometry = !rings.length && item.type === 'way'
        ? item.geometry?.map(point => hasGeometry(point) ? local(point) : null) ?? [] : [];
      site.markers.push({ id, name, address, center, kind, rings, geometry, ref: tags.ref });
    }
    if (item.type === 'node' && center && tags.entrance && tags.entrance !== 'no' && !restricted.test(tags.access || '')) {
      entrances.push({ center, main: ['main', 'yes'].includes(tags.entrance) });
    }
    addPath(site, item, local);
  }

  const markers = new Map(site.markers.map(marker => [marker.id, marker]));
  const stationFor = new Map();
  for (const item of elements) {
    if (item.type !== 'relation' || item.tags?.public_transport !== 'stop_area' || !item.members) continue;
    const stops = item.members.map(member => markers.get(member.type + '/' + member.ref)).filter(Boolean);
    const station = stops.find(stop => stop.kind === 'subway' && stop.name);
    if (!station) continue;
    for (const stop of stops) {
      if (stop.kind === 'subwayEntrance') stationFor.set(stop.id, station);
    }
  }
  for (const marker of site.markers) {
    if (marker.kind === 'subwayEntrance') {
      const station = stationFor.get(marker.id);
      const suffix = marker.ref ? marker.ref + ' 口' : '出口';
      const stationName = station?.name?.endsWith('站') ? station.name : station ? station.name + '站' : '地铁';
      marker.name = marker.name || stationName + ' ' + suffix;
    }
    marker.name ||= marker.kind === 'bus' ? '公交站' : '地铁站';
  }
  for (const place of [...site.buildings, ...site.markers]) {
    if (!place.name) continue;
    let arrival;
    if (place.kind === 'building') {
      const localEntrances = entrances.filter(entrance => outlineDistance(entrance.center, place.rings) <= 1.5);
      const preferred = localEntrances.filter(entrance => entrance.main);
      const door = closest(site.start, preferred.length ? preferred : localEntrances, Infinity);
      arrival = door?.center;
    } else if (place.kind !== 'subway') {
      arrival = place.center;
    }
    if (arrival) {
      const snap = snapToPath(site, arrival);
      if (snap?.offset <= 14) place.entrance = snap;
    }
    const localized = place.kind === 'bus' && !place.name.endsWith('公交站') ? [place.name + '公交站']
      : place.kind === 'subway' && !place.name.endsWith('站') ? [place.name + '站', place.name + '地铁站'] : [];
    place.aliases = localized;
    site.places.push(place);
  }
  for (const marker of site.markers) {
    const station = stationFor.get(marker.id);
    if (!station || !marker.entrance) continue;
    (station.entrances ??= []).push(marker.entrance);
  }
  return site;
}
