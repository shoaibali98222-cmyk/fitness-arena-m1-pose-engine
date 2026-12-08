import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_PATH, DEV_PATH, LAB_PATH, NAV_ITEMS } from "../app/src/nav.ts";

test("navigation covers the five M2 sections in order", () => {
  assert.deepEqual(NAV_ITEMS.map((i) => i.label), ["Dashboard", "Workout", "Missions", "Rankings", "Multiplayer"]);
});

test("paths and icons are unique and well formed", () => {
  const paths = NAV_ITEMS.map((i) => i.path);
  assert.equal(new Set(paths).size, paths.length);
  assert.equal(new Set(NAV_ITEMS.map((i) => i.icon)).size, NAV_ITEMS.length);
  for (const p of paths) assert.match(p, /^\/[a-z-]*$/);
  assert.equal(paths[0], "/");
});

test("every item has a summary, planned work and a valid stage", () => {
  for (const i of NAV_ITEMS) {
    assert.ok(i.summary.length > 10, i.label);
    assert.ok(i.planned.length >= 3, i.label);
    assert.ok(Number.isInteger(i.stage) && i.stage >= 1 && i.stage <= 5, i.label);
  }
});

test("developer routes do not collide with the app or the lab", () => {
  assert.ok(!NAV_ITEMS.some((i) => i.path === DEV_PATH));
  assert.ok(LAB_PATH.startsWith("/lab") && LAB_PATH.endsWith("/"));
  assert.ok(!NAV_ITEMS.some((i) => i.path.startsWith("/lab")));
});

test("the account route is outside the five main sections and does not collide with other routes", () => {
  assert.equal(ACCOUNT_PATH, "/account");
  assert.equal(NAV_ITEMS.length, 5);
  assert.ok(!NAV_ITEMS.some((i) => i.path === ACCOUNT_PATH));
  assert.notEqual(ACCOUNT_PATH, DEV_PATH);
  assert.ok(!ACCOUNT_PATH.startsWith("/lab"));
});
