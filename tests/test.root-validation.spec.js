import assert from "node:assert/strict";
import test from "node:test";
import { cloneMdast, composeMdast, getSourceId } from "../src/index.js";
import { validateClone, validateCloneGraph, validateRootClone } from "../src/clone.js";

/** @typedef {import('mdast').Root} Root */
/** @typedef {{next?: Link}} Link */
const options = { sources: {}, resolve: () => undefined };

/** @param {number} length */
function chain(length) {
  /** @type {Link} */
  const head = {};
  let tail = head;
  let shortcut = head;
  for (let index = 0; index < length; index++) {
    tail.next = {};
    tail = tail.next;
    if (index === Math.floor(length / 2)) shortcut = tail;
  }
  return { head, shortcut };
}

/** @param {Root} root */
function compareRootCount(root) {
  const children = validateCloneGraph(root.children);
  assert.equal(validateRootClone(root, children).entries, validateClone(root));
}

test("reuses validation of disjoint children without revisiting their descriptors", () => {
  let enumerations = 0;
  // Instrument only the internal validator: native cloning still rejects proxies.
  const data = new Proxy(
    { value: 1 },
    {
      ownKeys(target) {
        enumerations++;
        return Reflect.ownKeys(target);
      },
    },
  );
  /** @type {Root} */
  const root = {
    type: "root",
    children: [{ type: "thematicBreak", data }],
    data: { independent: { value: 2 } },
  };
  const expected = validateClone(root);
  const children = validateCloneGraph(root.children);
  assert.equal(enumerations, 2);
  assert.equal(validateRootClone(root, children).entries, expected);
  assert.equal(enumerations, 2);
});

test("preserves exact root entry counts for shared metadata and collection edges", () => {
  const shared = { nested: { value: 1 }, self: /** @type {unknown} */ (null) };
  shared.self = shared;
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "thematicBreak", data: { shared } }] };
  for (const alias of [
    shared,
    new Map([["alias", shared]]),
    new Set([shared]),
    new Error("x", { cause: shared }),
  ]) {
    root.data = { alias };
    compareRootCount(root);
    assert.deepEqual(composeMdast(root, options), cloneMdast(root));
  }
});

test("combines plain data detection of the root and its reused children", () => {
  for (const [inRoot, inChildren] of [
    [false, false],
    [false, true],
    [true, false],
  ]) {
    /** @type {Root} */
    const root = { type: "root", children: [{ type: "thematicBreak" }] };
    if (inRoot) root.data = { value: new Set([1]) };
    if (inChildren) root.children[0].data = { value: new Set([1]) };
    const children = validateCloneGraph(root.children);
    assert.equal(children.plain, !inChildren);
    assert.equal(validateRootClone(root, children).plain, !inRoot && !inChildren);
  }
});

test("retains circular metadata references back to the root", () => {
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "thematicBreak" }] };
  root.children[0].data = { owner: root };
  compareRootCount(root);
  const result = composeMdast(root, options);
  assert.equal(
    /** @type {{owner: Root}} */ (/** @type {unknown} */ (result.children[0].data)).owner,
    result,
  );
  assert.notEqual(result, root);
});

test("preserves the independent children depth safeguard even with a root shortcut", () => {
  const { head, shortcut } = chain(600);
  /** @type {Root} */
  const root = {
    type: "root",
    children: [{ type: "thematicBreak", data: { head } }],
    data: { shortcut },
  };
  assert.doesNotThrow(() => validateClone(root));
  assert.throws(() => composeMdast(root, options), /maximum nesting depth/);
});

test("accounts for the additional root depth and preserves shared-reference traversal order", () => {
  const { head, shortcut } = chain(509);
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "thematicBreak", data: { head } }] };
  const children = validateCloneGraph(root.children);
  assert.equal(children.maxDepth, 512);
  assert.throws(() => validateRootClone(root, children), /maximum nesting depth/);
  assert.throws(() => composeMdast(root, options), /maximum nesting depth/);
  root.data = { shortcut };
  compareRootCount(root);
  assert.deepEqual(composeMdast(root, options), cloneMdast(root));
});

test("validates root metadata even when the children graph is disjoint", () => {
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "thematicBreak" }] };
  for (const value of [
    () => {},
    Symbol(),
    new SharedArrayBuffer(1),
    new Uint8Array(new SharedArrayBuffer(1)),
    new Error("x", { cause: new SharedArrayBuffer(1) }),
  ]) {
    root.data = { value };
    assert.throws(
      () => composeMdast(root, options),
      /function or symbol|SharedArrayBuffer|shared-memory-backed view/,
    );
  }
  root.data = {
    get unsafe() {
      return assert.fail("getter invoked");
    },
  };
  assert.throws(() => composeMdast(root, options), /enumerable accessor/);
});

test("does not swallow or retry errors thrown by caller-owned metadata", () => {
  const error = new Error("iterator failed");
  const value = new Map([["key", 1]]);
  let calls = 0;
  Object.defineProperty(value, Symbol.iterator, {
    value() {
      if (++calls === 1) throw error;
      return value.entries();
    },
  });
  /** @type {Root} */
  const root = { type: "root", children: [], data: { value } };
  assert.throws(
    () => composeMdast(root, options),
    (cause) => cause === error,
  );
  assert.equal(calls, 1);
});

test("includes the root metadata and children in the same per-clone entry limit", (t) => {
  /** @type {Root} */
  const root = { type: "root", children: [], data: { values: new Uint8Array(999_998) } };
  const native = t.mock.method(globalThis, "structuredClone");
  assert.throws(() => composeMdast(root, options), /maximum number of entries/);
  delete root.data;
  root.children.push({ type: "thematicBreak", data: { values: new Uint8Array(999_996) } });
  assert.equal(validateClone(root.children), 1_000_000);
  assert.throws(() => composeMdast(root, options), /maximum number of entries/);
  assert.equal(native.mock.callCount(), 0);
});

test("reuses the root children count if the same root is registered as a source", () => {
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "html", value: "self" }] };
  const result = composeMdast(root, {
    sources: { self: root },
    resolve(node, sourceId) {
      return sourceId === undefined && node.type === "html" ? "self" : undefined;
    },
  });
  assert.deepEqual(result, root);
  assert.notEqual(result.children[0], root.children[0]);
  assert.equal(getSourceId(result.children[0]), "self");
});

test("does not reuse validation results across composition calls", () => {
  /** @type {Root} */
  const root = { type: "root", children: [{ type: "thematicBreak", data: { value: 1 } }] };
  composeMdast(root, options);
  root.children[0].data = { value: () => {} };
  assert.throws(() => composeMdast(root, options), /function or symbol/);
});
