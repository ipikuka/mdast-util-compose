import assert from "node:assert/strict";
import test from "node:test";
import { clone, validateClone } from "../src/clone.js";
import { composeMdast } from "../src/index.js";

test("clone safety", async function (t) {
  await t.test("should preserve cloneable data and circular metadata", function () {
    class Position {
      /** @type {number} */
      line = 1;
    }
    const data = {
      position: new Position(),
      map: new Map([["k", { value: 1 }]]),
      set: new Set([1]),
      date: new Date(0),
      regexp: /x/g,
      array: new Uint8Array([1]),
      view: new DataView(new ArrayBuffer(2)),
      self: /** @type {unknown} */ (null),
    };
    data.self = data;
    const copy = clone(data);
    assert.deepEqual(copy.position, { line: 1 });
    assert.equal(copy.self, copy);
    assert.deepEqual(copy.map, data.map);
    assert.notEqual(copy.map.get("k"), data.map.get("k"));
    assert.deepEqual(copy.set, data.set);
    assert.notEqual(copy.array.buffer, data.array.buffer);
  });
  await t.test("should reject enumerable accessors without invoking getters", function () {
    const data = {
      get value() {
        return assert.fail("getter invoked");
      },
    };
    assert.throws(() => clone(data), /enumerable accessor/);
  });
  await t.test("should reject functions and symbols in objects and collections", function () {
    for (const value of [
      { x: () => {} },
      { x: Symbol() },
      new Map([[Symbol(), 1]]),
      new Set([() => {}]),
    ]) {
      assert.throws(() => clone(value), /function or symbol/);
    }
  });
  await t.test("should reject shared buffers and views", function () {
    const buffer = new SharedArrayBuffer(4);
    for (const value of [buffer, new Uint8Array(buffer), new DataView(buffer)]) {
      assert.throws(() => clone({ value }), /SharedArrayBuffer|shared-memory-backed view/);
    }
  });
  await t.test("should wrap unsupported native clone errors", function () {
    for (const value of [new WeakMap(), new Proxy({}, {})]) {
      assert.throws(() => clone({ value }), /Unable to clone AST data/);
    }
  });
  await t.test("should validate non-enumerable error causes", function () {
    assert.throws(
      () => clone(new Error("x", { cause: new SharedArrayBuffer(1) })),
      /SharedArrayBuffer/,
    );
    const error = new Error("x");
    Object.defineProperty(error, "cause", {
      get() {
        return assert.fail("getter invoked");
      },
    });
    assert.throws(() => clone(error), /accessor error cause/);
    assert.equal(clone(new Error("x")).message, "x");
  });
  await t.test("should enforce internal validator limits when supplied", function () {
    assert.throws(() => validateClone({ a: { b: {} } }, 1, 100), /maximum nesting depth/);
    assert.throws(() => validateClone({ a: 1, b: 2 }, 10, 1), /maximum number of entries/);
    validateClone({ a: 1 }, 1, 1);
    validateClone({ a: { b: {} } }, 2, 2);
  });
  await t.test("should leave unused unsafe sources untouched", function () {
    const data = {
      get value() {
        return assert.fail("unused getter");
      },
    };
    const tree = { type: /** @type {const} */ ("root"), children: [], data };
    assert.deepEqual(
      composeMdast(
        { type: "root", children: [] },
        { sources: { unused: tree }, resolve: () => undefined },
      ),
      { type: "root", children: [] },
    );
  });
});
