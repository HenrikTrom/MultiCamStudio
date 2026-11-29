import assert from 'node:assert/strict';
import test from 'node:test';
import { createView, orbitView, panView, pickOrbitCenter, projectPoint, toViewPoint } from '../src/components/orbit.ts';

const size = { width: 980, height: 600 };
const origin = [0, 0, 0];
const closePoint = (actual, expected, tolerance = 1e-9) => {
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < tolerance,
    `${JSON.stringify(actual)} differs from ${JSON.stringify(expected)}`));
};

test('vertical and horizontal rotations can complete full turns in either direction', () => {
  for (const [dx, dy] of [[720, 0], [-720, 0], [0, 720], [0, -720]]) {
    let view = createView();
    for (let step = 0; step < 16; step++) view = orbitView(view, dx / 16, dy / 16, origin);
    closePoint(toViewPoint(view, [0.4, 0.7, 0.2]), [0.4, 0.7, 0.2]);
  }
  closePoint(toViewPoint(orbitView(createView(), 0, 360, origin), [0, 1, 0]), [0, -1, 0]);
});

test('drag axes remain perpendicular to mouse movement after the scene is tilted', () => {
  const tilted = orbitView(createView(), 0, 180, origin);
  closePoint(toViewPoint(orbitView(tilted, 180, 0, origin), [0, 1, 0]), [1, 0, 0]);
  const turned = orbitView(createView(), 180, 0, origin);
  closePoint(toViewPoint(orbitView(turned, 0, 180, origin), [1, 0, 0]), [0, 1, 0]);
  // A diagonal drag's perpendicular axis is invariant under that rotation.
  closePoint(toViewPoint(orbitView(createView(), 60, 80, origin), [0.8, 0.6, 0]), [0.8, 0.6, 0]);
});

test('an off-center cursor pivot stays fixed throughout repeated arbitrary rotations', () => {
  let view = orbitView(createView(), 40, -90, origin);
  view.translation = [0.1, -0.2, 0.3];
  const point = [0.3, 0.6, -0.2];
  const pivot = toViewPoint(view, point);
  const before = projectPoint(pivot, size, view.zoom);
  for (let step = 0; step < 1000; step++) view = orbitView(view, 4.5, -2.7, pivot);
  closePoint(toViewPoint(view, point), pivot);
  const after = projectPoint(toViewPoint(view, point), size, view.zoom);
  closePoint([after.x, after.y], [before.x, before.y]);
  const other = [0.9, 0.1, 0.4];
  const originalDistance = Math.hypot(...point.map((value, index) => value - other[index]));
  const transformed = toViewPoint(view, other);
  assert.ok(Math.abs(Math.hypot(...pivot.map((value, index) => value - transformed[index])) - originalDistance) < 1e-9);
});

test('cursor picking uses marker and frustum depth, with an empty-space fallback', () => {
  const center = [0.4, -0.2, -0.6];
  const marker = projectPoint(center, size, 1);
  closePoint(pickOrbitCenter([marker.x, marker.y], [{ center, corners: [] }], size, 1), center);
  const cursor = [size.width / 2 + 100, size.height / 2 + 50];
  const shape = { center: [0, 0, -1], corners: [[-1, -1, 0.5], [1, -1, 0.5], [1, 1, 0.5], [-1, 1, 0.5]] };
  const picked = pickOrbitCenter(cursor, [shape], size, 1);
  assert.ok(Math.abs(picked[2] - 0.5) < 1e-9, 'Nearest frustum face supplies the depth');
  const projected = projectPoint(picked, size, 1);
  closePoint([projected.x, projected.y], cursor);
  const empty = pickOrbitCenter(cursor, [], size, 1, -0.7);
  assert.equal(empty[2], -0.7);
  const projectedEmpty = projectPoint(empty, size, 1);
  closePoint([projectedEmpty.x, projectedEmpty.y], cursor);
});

test('panning follows the cursor at the current orbit depth and zoom', () => {
  const view = createView();
  view.zoom = 1.7;
  const point = [0.3, -0.1, -0.5];
  const before = projectPoint(point, size, view.zoom);
  const after = projectPoint(toViewPoint(panView(view, 48, 24, size, point[2]), point), size, view.zoom);
  closePoint([after.x - before.x, after.y - before.y], [48, 24]);
});
