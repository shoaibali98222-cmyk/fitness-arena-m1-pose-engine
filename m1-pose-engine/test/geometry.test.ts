import { test } from "node:test";
import assert from "node:assert/strict";
import { angle2D, angle3D, median, stdDev } from "../src/geometry.ts";

test("angle2D: right angle, straight line, degenerate", () => {
  assert.ok(Math.abs(angle2D({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 })! - 90) < 1e-9);
  assert.ok(Math.abs(angle2D({ x: -1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 })! - 180) < 1e-9);
  assert.equal(angle2D({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }), null);
});
test("angle3D uses depth", () => {
  assert.ok(Math.abs(angle3D({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })! - 90) < 1e-9);
});
test("median and stdDev", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.ok(Math.abs(stdDev([2, 4, 4, 4, 5, 5, 7, 9]) - 2) < 1e-9);
});
