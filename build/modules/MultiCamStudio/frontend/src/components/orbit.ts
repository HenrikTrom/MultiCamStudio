export type Point3 = [number, number, number];
type Quaternion = [number, number, number, number];
export type View = { rotation: Quaternion; translation: Point3; zoom: number };
type Size = { width: number; height: number };
type Shape = { center: Point3; corners: Point3[] };

const eyeDistance = 3.4;
const rotationSpeed = Math.PI / 360;
const add = (a: Point3, b: Point3): Point3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subtract = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (v: Point3, factor: number): Point3 => [v[0] * factor, v[1] * factor, v[2] * factor];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];

export const createView = (): View => ({ rotation: [0, 0, 0, 1], translation: [0, 0, 0], zoom: 1 });

function multiply(a: Quaternion, b: Quaternion): Quaternion {
  const [x, y, z, w] = a, [u, v, s, t] = b;
  const result: Quaternion = [w * u + x * t + y * s - z * v, w * v - x * s + y * t + z * u,
    w * s + x * v - y * u + z * t, w * t - x * u - y * v - z * s];
  const length = Math.hypot(...result);
  return result.map((value) => value / length) as Quaternion;
}

function rotate(rotation: Quaternion, point: Point3): Point3 {
  const vector: Point3 = [rotation[0], rotation[1], rotation[2]];
  const twiceCross = scale(cross(vector, point), 2);
  return add(point, add(scale(twiceCross, rotation[3]), cross(vector, twiceCross)));
}

export function toViewPoint(view: View, point: Point3): Point3 {
  return add(rotate(view.rotation, point), view.translation);
}

function projectionScale(size: Size, zoom: number, depth: number) {
  return Math.min(size.width, size.height) * 0.42 * zoom * eyeDistance / Math.max(1.8, eyeDistance - depth);
}

export function projectPoint(point: Point3, size: Size, zoom: number) {
  const factor = projectionScale(size, zoom, point[2]);
  return { x: size.width / 2 + point[0] * factor, y: size.height / 2 - point[1] * factor, z: point[2] };
}

function unproject(cursor: [number, number], depth: number, size: Size, zoom: number): Point3 {
  const factor = projectionScale(size, zoom, depth);
  return [(cursor[0] - size.width / 2) / factor, -(cursor[1] - size.height / 2) / factor, depth];
}

function intersectTriangle(direction: Point3, a: Point3, b: Point3, c: Point3): number | null {
  const edge1 = subtract(b, a), edge2 = subtract(c, a);
  const h = cross(direction, edge2), determinant = dot(edge1, h);
  if (Math.abs(determinant) < 1e-10) return null;
  const fromA = subtract([0, 0, eyeDistance], a);
  const u = dot(fromA, h) / determinant;
  if (u < 0 || u > 1) return null;
  const q = cross(fromA, edge1), v = dot(direction, q) / determinant;
  if (v < 0 || u + v > 1) return null;
  const distance = dot(edge2, q) / determinant;
  return distance > 0 ? distance : null;
}

// Prefer geometry under the cursor; empty space uses the current orbit-depth plane.
export function pickOrbitCenter(cursor: [number, number], shapes: Shape[], size: Size, zoom: number, depth = 0): Point3 {
  let markerDistance = 8, marker: Point3 | null = null;
  for (const shape of shapes) {
    const projected = projectPoint(shape.center, size, zoom);
    const distance = Math.hypot(projected.x - cursor[0], projected.y - cursor[1]);
    if (distance < markerDistance) { markerDistance = distance; marker = shape.center; }
  }
  if (marker) return unproject(cursor, marker[2], size, zoom);

  const atPlane = unproject(cursor, 0, size, zoom);
  const direction: Point3 = [atPlane[0], atPlane[1], -eyeDistance];
  let nearest = Infinity;
  for (const { center, corners } of shapes) {
    const triangles: Point3[][] = corners.map((corner, index) => [center, corner, corners[(index + 1) % corners.length]]);
    if (corners.length === 4) triangles.push([corners[0], corners[1], corners[2]], [corners[0], corners[2], corners[3]]);
    for (const [a, b, c] of triangles) {
      const distance = intersectTriangle(direction, a, b, c);
      if (distance !== null) nearest = Math.min(nearest, distance);
    }
  }
  return unproject(cursor, Number.isFinite(nearest) ? eyeDistance + direction[2] * nearest : depth, size, zoom);
}

export function orbitView(view: View, dx: number, dy: number, pivot: Point3): View {
  const distance = Math.hypot(dx, dy);
  if (!distance) return view;
  const sine = Math.sin(distance * rotationSpeed / 2) / distance;
  // In screen space this axis is (dy, -dx), perpendicular to the mouse motion.
  const delta: Quaternion = [dy * sine, dx * sine, 0, Math.cos(distance * rotationSpeed / 2)];
  return { ...view, rotation: multiply(delta, view.rotation),
    translation: add(pivot, rotate(delta, subtract(view.translation, pivot))) };
}

export function panView(view: View, dx: number, dy: number, size: Size, depth: number): View {
  const factor = projectionScale(size, view.zoom, depth);
  return { ...view, translation: add(view.translation, [dx / factor, -dy / factor, 0]) };
}
