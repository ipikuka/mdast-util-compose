import assert from "node:assert/strict";
import test from "node:test";
import { composeMdast } from "../src/index.js";
import { validateClone } from "../src/clone.js";

/** @typedef {import('mdast').Root} Root */
/** @type {import('../src/index.js').Resolve} */
const resolve = (node) => (node.type === "html" ? node.value : undefined);
const limitError =
  /Composition exceeds the maximum total number of clone data entries \(5000000\)/;

/** @param {number} count @param {string} [key] @returns {Root} */
function input(count, key = "s") {
  return {
    type: "root",
    children: Array.from({ length: count }, () => ({ type: "html", value: key })),
  };
}

/** @returns {Root} */
function source() {
  // 1004 entries per clone of the children array, including structural properties.
  return {
    type: "root",
    children: [{ type: "thematicBreak", data: { values: new Uint8Array(1000) } }],
  };
}

test("aggregate clone entries", async function (t) {
  await t.test(
    "should reject repeated and nested expansion before any native clone",
    function (t) {
      const native = t.mock.method(globalThis, "structuredClone");
      const sources = { s: source(), nested: input(100) };
      assert.throws(() => composeMdast(input(50, "nested"), { sources, resolve }), limitError);
      assert.throws(() => composeMdast(input(5000), { sources, resolve }), limitError);
      assert.equal(native.mock.callCount(), 0);
      // Original limits still apply independently of the metadata budget.
      assert.throws(
        () => composeMdast(input(5000), { sources, resolve, maxOccurrences: 1 }),
        /Maximum source occurrence count/,
      );
      assert.equal(native.mock.callCount(), 0);
    },
  );

  await t.test(
    "should count root metadata and exclude unused source root metadata",
    function (t) {
      const native = t.mock.method(globalThis, "structuredClone");
      const tree = input(4965);
      // 4965 * (1004 + 3) + 2 = 4,999,757; root metadata adds 302 entries.
      tree.data = { values: new Uint8Array(300) };
      const s = source();
      s.data = {
        get unsafe() {
          return assert.fail("source root metadata read");
        },
      };
      assert.throws(() => composeMdast(tree, { sources: { s }, resolve }), limitError);
      assert.equal(native.mock.callCount(), 0);
      const actual = composeMdast(input(1), {
        sources: { s, unused: { type: "root", children: [], data: { invalid: () => {} } } },
        resolve,
      });
      assert.equal(actual.children.length, 1);
      assert.equal(native.mock.callCount(), 2);
    },
  );

  await t.test(
    "should not double count validation or persist budgets between invocations",
    function () {
      const s = source();
      const options = { sources: { s }, resolve };
      // Over half the aggregate limit; charging both validation passes would fail.
      const tree = input(2600);
      for (let index = 0; index < 2; index++) {
        const result = composeMdast(tree, options);
        assert.equal(result.children.length, 2600);

        const first = /** @type {{ values: Uint8Array }} */ (
          /** @type {unknown} */ (result.children[0].data)
        );

        const second = /** @type {{ values: Uint8Array }} */ (
          /** @type {unknown} */ (result.children[1].data)
        );

        assert.notEqual(first.values, second.values);
      }
      // Changes between invocations must be validated afresh.
      s.children[0].data = { invalid: () => {} };
      assert.throws(() => composeMdast(input(1), options), /function or symbol/);
    },
  );

  await t.test("should count shared and circular metadata once per cloned graph", function () {
    const shared = { values: new Uint8Array(1000), self: /** @type {unknown} */ (null) };
    shared.self = shared;
    const s = source();
    s.children[0].data = { a: shared, b: shared };
    const options = { sources: { s }, resolve };
    const result = composeMdast(input(2600), options);

    const data = /** @type {{ a: typeof shared, b: typeof shared }} */ (
      /** @type {unknown} */ (result.children[0].data)
    );

    const second = /** @type {{ a: typeof shared, b: typeof shared }} */ (
      /** @type {unknown} */ (result.children[1].data)
    );

    assert.equal(data.a, data.b);
    assert.equal(data.a.self, data.a);
    assert.notEqual(data.a, second.a);
  });

  await t.test(
    "should account for preserved structural aliases before cloning them",
    function (t) {
      const native = t.mock.method(globalThis, "structuredClone");
      const s = source();
      const shared = s.children[0];
      /** @type {import('mdast').Blockquote} */
      const skipped = {
        type: "blockquote",
        children: [/** @type {import('mdast').ThematicBreak} */ (shared)],
      };

      for (const reversed of [false, true]) {
        const tree = input(4960);
        tree.children.unshift(...(reversed ? [shared, skipped] : [skipped, shared]));
        tree.data = { values: new Uint8Array(0) };

        // Reserve exactly the aggregate limit during planning. Isolating the
        // preserved structural alias requires another clone and must fail
        // before that clone or any source clone is allocated.
        const remaining = 5_000_000 - validateClone(tree) - 4960 * validateClone(s.children);
        assert.ok(remaining > 0);
        tree.data = { values: new Uint8Array(remaining) };
        assert.equal(validateClone(tree) + 4960 * validateClone(s.children), 5_000_000);
        const before = native.mock.callCount();

        assert.throws(
          () =>
            composeMdast(tree, {
              sources: { s },
              resolve(node, sourceId) {
                return node === skipped ? false : resolve(node, sourceId);
              },
            }),
          limitError,
        );
        assert.equal(native.mock.callCount() - before, 1);
      }
    },
  );

  await t.test("should charge additional clones of shared structural nodes", function () {
    const node = source().children[0];
    /** @type {Root} */
    const tree = { type: "root", children: Array.from({ length: 5000 }, () => node) };
    // The initial graph fits, but independent structural copies exceed the total limit.
    assert.throws(() => composeMdast(tree, { sources: {}, resolve }), limitError);
  });
});
