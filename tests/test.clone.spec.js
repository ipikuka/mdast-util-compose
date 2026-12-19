import assert from "node:assert/strict";
import test from "node:test";
import { clone, validateClone, validateCloneGraph } from "../src/clone.js";
import { cloneMdast, composeMdast } from "../src/index.js";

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
  await t.test("should recognize plain data conservatively", function () {
    class Position {
      line = 1;
    }
    const shared = { value: 1 };
    const circular = { list: [shared, shared, null], self: /** @type {unknown} */ (null) };
    circular.self = circular;
    for (const value of [1, [], {}, circular]) {
      assert.equal(validateCloneGraph(value).plain, true);
    }
    for (const value of [
      new Position(),
      /** @type {unknown} */ (Object.create(null)),
      new Map([["k", 1]]),
      new Set([1]),
      new Date(0),
      new Error("x"),
      new Uint8Array(1),
      new ArrayBuffer(1),
    ]) {
      assert.equal(validateCloneGraph({ list: [value] }).plain, false);
    }
  });
  await t.test("should inspect the clone unless the validated value is plain", function (t) {
    const unsafe = {
      get value() {
        return assert.fail("getter invoked");
      },
    };
    t.mock.method(globalThis, "structuredClone", () => unsafe);
    assert.equal(clone({ a: 1 }), unsafe);
    assert.equal(clone({ a: 1 }, 1, undefined, true), unsafe);
    assert.throws(() => clone({ a: 1 }, 1), /enumerable accessor/);
    assert.throws(() => clone({ a: new Map([["k", 1]]) }), /enumerable accessor/);
  });
  await t.test("should reject shared memory that only its clone reveals", function () {
    const buffer = new SharedArrayBuffer(4);
    Object.defineProperty(buffer, Symbol.toStringTag, { value: "Object" });
    assert.equal(validateClone({ buffer }), 1);
    /** @returns {import('mdast').Root} */
    const tree = () => ({ type: "root", children: [{ type: "html", value: "s" }] });
    const inChildren = tree();
    inChildren.children[0].data = /** @type {import('mdast').HtmlData} */ ({ buffer });
    const inRoot = tree();
    inRoot.data = /** @type {import('mdast').RootData} */ ({ buffer });
    const options = { sources: {}, resolve: () => undefined };
    for (const unsafe of [inChildren, inRoot]) {
      assert.throws(() => cloneMdast(unsafe), /SharedArrayBuffer/);
      assert.throws(() => composeMdast(unsafe, options), /SharedArrayBuffer/);
    }
    assert.throws(
      () =>
        composeMdast(tree(), {
          sources: { s: inChildren },
          resolve: (node, sourceId) =>
            sourceId === undefined && node.type === "html" ? "s" : undefined,
        }),
      /SharedArrayBuffer/,
    );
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
