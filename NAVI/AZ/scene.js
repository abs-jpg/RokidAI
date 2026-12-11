export const WIDTH = 440;
export const HEIGHT = 244;
const NEAR_PLANE = 0.55;

export function sweepView(position, heading, progress) {
  const eased = progress * progress * (3 - 2 * progress);
  const offset = 1 - eased;
  const swing = Math.sin((eased - 0.34) * Math.PI * 1.7) * offset;
  return {
    position: {
      x: position.x - 3.4 * offset * Math.sin(heading) - 2 * swing * Math.cos(heading),
      y: position.y + 1.3 * offset,
      z: position.z - 3.4 * offset * Math.cos(heading) + 2 * swing * Math.sin(heading)
    },
    heading: heading + 0.57 * swing
  };
}

function frame(ctx) {
  ctx.strokeStyle = '#2b6944';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, WIDTH - 1, HEIGHT - 1);
  ctx.strokeStyle = '#62b77e';
  ctx.beginPath();
  for (const [x, y, horizontal, vertical] of [[1, 1, 1, 1], [WIDTH - 1, 1, -1, 1],
    [1, HEIGHT - 1, 1, -1], [WIDTH - 1, HEIGHT - 1, -1, -1]]) {
    ctx.moveTo(x + horizontal * 14, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + vertical * 14);
  }
  ctx.stroke();
}

export function renderLocation(ctx, elapsed, active) {
  const x = WIDTH / 2;
  const y = HEIGHT / 2;
  ctx.fillStyle = '#07190f';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#1b432b';
  ctx.beginPath();
  for (let offset = -192; offset <= 192; offset += 24) {
    ctx.moveTo(x + offset, 14);
    ctx.lineTo(x + offset, HEIGHT - 14);
    if (Math.abs(offset) > 72) continue;
    ctx.moveTo(14, y + offset);
    ctx.lineTo(WIDTH - 14, y + offset);
  }
  ctx.stroke();
  for (const radius of [24, 48, 72]) {
    ctx.strokeStyle = '#3a8052';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (active) {
    const angle = elapsed / 325;
    for (let ray = 12; ray >= 0; ray--) {
      const bearing = angle - ray * 0.055;
      ctx.strokeStyle = `rgba(113, 255, 155, ${0.68 * (1 - ray / 13)})`;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(bearing) * 72, y + Math.sin(bearing) * 72);
      ctx.stroke();
    }
  }
  ctx.fillStyle = active ? '#9dffb9' : '#508562';
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fill();
  frame(ctx);
  ctx.flush();
}

const HORIZONTAL_FOV = 30 * Math.PI / 180;
const FOCAL_LENGTH = WIDTH / (2 * Math.tan(HORIZONTAL_FOV / 2));
const FRUSTUM_X = WIDTH / (2 * FOCAL_LENGTH);
const FRUSTUM_Y = HEIGHT / (2 * FOCAL_LENGTH);
const MAP_VIEW_DISTANCE = 270;

function cameraAt(position, { heading, pitch = 0, roll = 0 }) {
  const sin = Math.sin(heading);
  const cos = Math.cos(heading);
  const tilt = Math.sin(pitch);
  const level = Math.cos(pitch);
  const rollSin = Math.sin(roll);
  const rollCos = Math.cos(roll);
  return ({ x, y, z }) => {
    const east = x - position.x;
    const up = y - position.y - 1.65;
    const north = z - position.z;
    const forward = east * sin + north * cos;
    const side = east * cos - north * sin;
    const vertical = up * level - forward * tilt;
    return [side * rollCos + vertical * rollSin, vertical * rollCos - side * rollSin, forward * level + up * tilt];
  };
}

function project([x, y, depth]) {
  return [WIDTH / 2 + x * FOCAL_LENGTH / depth, HEIGHT / 2 - y * FOCAL_LENGTH / depth];
}

function segment(ctx, a, b) {
  // Clip to the five camera planes before projecting.
  let start = 0;
  let end = 1;
  for (const [first, last] of [
    [a[2] - NEAR_PLANE, b[2] - NEAR_PLANE],
    [a[2] * FRUSTUM_X + a[0], b[2] * FRUSTUM_X + b[0]],
    [a[2] * FRUSTUM_X - a[0], b[2] * FRUSTUM_X - b[0]],
    [a[2] * FRUSTUM_Y + a[1], b[2] * FRUSTUM_Y + b[1]],
    [a[2] * FRUSTUM_Y - a[1], b[2] * FRUSTUM_Y - b[1]]
  ]) {
    if (first < 0 && last < 0) return;
    if (first < 0) start = Math.max(start, first / (first - last));
    if (last < 0) end = Math.min(end, first / (first - last));
    if (start > end) return;
  }
  const at = factor => project(a.map((value, index) => value + factor * (b[index] - value)));
  ctx.moveTo(...at(start));
  ctx.lineTo(...at(end));
}

const elevation = (point, y) => ({ ...point, y });
const horizontalDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function buildingInView(camera, building) {
  let outside = 31;
  const { left, right, south, north } = building.bounds;
  for (const x of [left, right]) {
    for (const z of [south, north]) {
      for (const y of [building.base, building.base + building.height]) {
        const [side, vertical, depth] = camera({ x, y, z });
        const planes = (depth < NEAR_PLANE ? 1 : 0)
          | (side < -depth * FRUSTUM_X ? 2 : 0) | (side > depth * FRUSTUM_X ? 4 : 0)
          | (vertical < -depth * FRUSTUM_Y ? 8 : 0) | (vertical > depth * FRUSTUM_Y ? 16 : 0);
        outside &= planes;
        if (!outside) return true;
      }
    }
  }
  return false;
}

function drawPaths(ctx, camera, site, position) {
  ctx.lineWidth = 1;
  for (const road of [true, false]) {
    ctx.strokeStyle = road ? '#306046' : '#3c8960';
    ctx.beginPath();
    for (const path of site.paths) {
      if (path.road !== road || Math.min(horizontalDistance(path.from, position),
        horizontalDistance(path.to, position)) > MAP_VIEW_DISTANCE) continue;
      segment(ctx, camera(path.from), camera(path.to));
    }
    ctx.stroke();
  }
}

function routeLine(ctx, camera, route) {
  if (!route) return;
  const points = route.points.map(point => camera(elevation(point, point.y + 0.06)));
  ctx.beginPath();
  for (let index = 1; index < points.length; index++) segment(ctx, points[index - 1], points[index]);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#1e7c44';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = '#90ffae';
  ctx.lineWidth = 3;
  ctx.stroke();
}

function drawBuilding(ctx, camera, building, selected) {
  const { rings, base, height } = building;
  const levels = Math.max(1, Math.min(18, Math.round(height / 3)));
  ctx.beginPath();
  for (const outline of rings) {
    for (let index = 0; index < outline.length; index++) {
      const a = outline[index];
      const b = outline[(index + 1) % outline.length];
      const bays = Math.max(1, Math.min(15, Math.ceil(horizontalDistance(a, b) / 5)));
      for (let level = 0; level <= levels; level++) {
        const y = base + height * level / levels;
        segment(ctx, camera(elevation(a, y)), camera(elevation(b, y)));
      }
      for (let bay = 0; bay < bays; bay++) {
        const factor = bay / bays;
        const point = { x: a.x + (b.x - a.x) * factor, z: a.z + (b.z - a.z) * factor };
        segment(ctx, camera(elevation(point, base)), camera(elevation(point, base + height)));
      }
    }
  }
  ctx.lineWidth = selected ? 1.6 : 1;
  ctx.strokeStyle = selected ? '#9bffb7' : '#58ae79';
  ctx.stroke();
}

const markerCode = { bus: '公交', subway: '地铁', subwayEntrance: '出口' };

function drawMarker(ctx, camera, marker, selected, glyphs) {
  const { center, kind, rings, geometry } = marker;
  ctx.beginPath();
  for (const outline of rings) {
    for (let index = 0; index < outline.length; index++) {
      const a = outline[index];
      const b = outline[(index + 1) % outline.length];
      segment(ctx, camera(elevation(a, 0.12)), camera(elevation(b, 0.12)));
    }
  }
  for (let index = 1; index < geometry.length; index++) {
    if (geometry[index] && geometry[index - 1]) segment(ctx, camera(geometry[index - 1]), camera(geometry[index]));
  }
  segment(ctx, camera(center), camera(elevation(center, 2.9)));
  ctx.lineWidth = selected ? 2 : 1.2;
  ctx.strokeStyle = selected ? '#bcffd0' : '#8bffab';
  ctx.stroke();

  const point = camera(elevation(center, 2.9));
  if (point[2] < NEAR_PLANE) return;
  const [x, y] = project(point);
  if (x < 15 || x > WIDTH - 15 || y < 9 || y > HEIGHT - 9) return;
  if (glyphs.some(glyph => Math.abs(glyph.x - x) < 32 && Math.abs(glyph.y - y) < 20)) return;
  glyphs.push({ x, y });
  ctx.clearRect(x - 15, y - 9, 30, 18);
  ctx.strokeRect(x - 15, y - 9, 30, 18);
  ctx.fillStyle = '#b9ffcb';
  ctx.font = '600 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(markerCode[kind], x, y, 26);
}

function buildingAnchor(building, position, camera) {
  let minimum = Infinity;
  let anchor = null;
  for (const outline of building.rings) {
    for (let index = 0; index < outline.length; index++) {
      const a = outline[index];
      const b = outline[(index + 1) % outline.length];
      const point = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      const distance = horizontalDistance(point, position);
      if (distance >= minimum) continue;
      const projected = labelAnchor(camera, point, building.base + building.height);
      if (!projected) continue;
      minimum = distance;
      anchor = projected;
    }
  }
  return anchor;
}

function labelAnchor(camera, point, height) {
  // Move the anchor down the wall when the roof is above the screen.
  for (const y of [height, height * 0.63, height * 0.28, 1.65]) {
    const transformed = camera(elevation(point, y));
    if (transformed[2] < NEAR_PLANE) continue;
    const [x, screenY] = project(transformed);
    if (x >= 0 && x <= WIDTH && screenY >= 0 && screenY <= HEIGHT) return [x, screenY];
  }
  return null;
}

function drawLabel(ctx, camera, position, place, selected, placed) {
  const anchor = place.kind === 'building' ? buildingAnchor(place, position, camera)
    : labelAnchor(camera, place.center, 2.9);
  if (!anchor) return;
  const [anchorX, anchorY] = anchor;
  const kind = markerCode[place.kind];
  const name = kind && place.kind !== 'subwayEntrance' && !place.name.startsWith(kind) && !place.name.endsWith(kind)
    ? kind + ' · ' + place.name : place.name;
  ctx.font = '600 14px sans-serif';
  const width = Math.max(45, Math.min(202, ctx.measureText(name).width + 16));
  const x = Math.max(4, Math.min(WIDTH - width - 4, anchorX - width / 2));
  const height = 22;
  const collides = y => placed.some(box => x < box.x + box.width + 4 && x + width + 4 > box.x
    && y < box.y + height + 3 && y + height + 3 > box.y);
  const offsets = [-34, -60, 17, -86, 43];
  const y = offsets.map(offset => anchorY + offset)
    .find(top => top >= 3 && top + height <= HEIGHT - 3 && !collides(top));
  if (y == null) return;
  placed.push({ x, y, width });
  ctx.clearRect(x, y, width, height);
  ctx.lineWidth = selected ? 1.5 : 1;
  ctx.strokeStyle = selected ? '#aaffbf' : '#78cf98';
  ctx.beginPath();
  ctx.moveTo(x + width / 2, y < anchorY ? y + height : y);
  ctx.lineTo(anchorX, anchorY);
  ctx.stroke();
  ctx.strokeRect(x, y, width, height);
  ctx.fillStyle = selected ? '#d7ffe1' : '#b0f3c5';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, x + width / 2, y + height / 2, width - 10);
}

export function renderScene(ctx, site, position, view, route, destination) {
  const camera = cameraAt(position, view);
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  drawPaths(ctx, camera, site, position);
  const withinRange = place => horizontalDistance(place.center, position) <= MAP_VIEW_DISTANCE
    || place.rings.some(outline => outline.some(point => horizontalDistance(point, position) <= MAP_VIEW_DISTANCE));
  const buildings = site.buildings.filter(building => withinRange(building) && buildingInView(camera, building));
  const markers = site.markers.filter(withinRange).sort((a, b) =>
    Number(b.id === destination?.id) - Number(a.id === destination?.id)
    || horizontalDistance(a.center, position) - horizontalDistance(b.center, position));
  for (const building of buildings) drawBuilding(ctx, camera, building, building.id === destination?.id);
  routeLine(ctx, camera, route);
  const glyphs = [];
  for (const marker of markers) drawMarker(ctx, camera, marker, marker.id === destination?.id, glyphs);
  const labels = [...markers, ...buildings.filter(building => building.name)].sort((a, b) =>
    Number(b.id === destination?.id) - Number(a.id === destination?.id)
    || Number(a.kind === 'building') - Number(b.kind === 'building')
    || horizontalDistance(a.center, position) - horizontalDistance(b.center, position));
  const placed = [];
  for (const place of labels) drawLabel(ctx, camera, position, place, place.id === destination?.id, placed);
  frame(ctx);
  ctx.flush();
}

