import assert from "node:assert/strict";
import test from "node:test";
import { composeMdast, getSourceId } from "../src/index.js";

/** @typedef {import('mdast').Root} Root */
/** @typedef {import('mdast').RootContent} RootContent */
/** @typedef {import('mdast').Paragraph} Paragraph */
/** @typedef {import('mdast').Text} Text */

/** @param {RootContent[]} children @returns {Root} */
function root(...children) {
  return { type: "root", children };
}
/** @param {string} value @returns {Paragraph} */
function paragraph(value) {
  return { type: "paragraph", children: [{ type: "text", value }] };
}
/** @param {string} value @returns {import('mdast').Html} */
function include(value) {
  return { type: "html", value };
}
/** @type {import('../src/index.js').Resolve} */
const resolve = (node) => (node.type === "html" ? node.value : undefined);

test("composeMdast", async function (t) {
  await t.test("should compose in occurrence order and track source identities", function () {
    const intro = root(paragraph("intro"), include("note"));
    const note = root(paragraph("note"));
    const input = root(
      paragraph("article"),
      include("intro"),
      include("note"),
      paragraph("end"),
    );
    const actual = composeMdast(input, { sources: { note, intro }, resolve });
    assert.deepEqual(
      actual,
      root(
        paragraph("article"),
        paragraph("intro"),
        paragraph("note"),
        paragraph("note"),
        paragraph("end"),
      ),
    );
    assert.deepEqual(actual.children.map(getSourceId), [
      undefined,
      "intro",
      "note",
      "note",
      undefined,
    ]);
    assert.equal(getSourceId(actual), undefined);
    assert.equal(getSourceId(note.children[0]), undefined);
    assert.notEqual(actual.children[2], actual.children[3]);
    const copy = /** @type {Paragraph} */ (actual.children[2]);
    const text = /** @type {Text} */ (copy.children[0]);
    assert.equal(getSourceId(text), "note");
    text.value = "changed";
    assert.deepEqual(actual.children[3], paragraph("note"));
    assert.deepEqual(note, root(paragraph("note")));
    assert.deepEqual(input.children[1], include("intro"));
    assert.equal(getSourceId(structuredClone(text)), undefined);
    assert.equal(getSourceId(text), "note");
  });

  await t.test("should resolve original nodes in their owning source context", function () {
    const a = include("local");
    const b = include("local");
    const input = root(include("a"), include("b"));
    const actual = composeMdast(input, {
      sources: { a: root(a), b: root(b), one: root(paragraph("1")), two: root(paragraph("2")) },
      resolve(node, sourceId) {
        if (node === a) {
          assert.equal(sourceId, "a");
          return "one";
        }
        if (node === b) {
          assert.equal(sourceId, "b");
          return "two";
        }
        if (node.type === "html") {
          assert.equal(sourceId, undefined);
          return node.value;
        }
        return undefined;
      },
    });
    assert.deepEqual(actual, root(paragraph("1"), paragraph("2")));
    assert.deepEqual(actual.children.map(getSourceId), ["one", "two"]);
  });

  await t.test("should preserve skipped subtrees and their identities", function () {
    const nested = {
      type: /** @type {const} */ ("blockquote"),
      children: [paragraph("keep"), include("absent")],
    };
    const source = root(nested);
    const actual = composeMdast(root(include("s")), {
      sources: { s: source },
      resolve(node) {
        if (node.type === "blockquote") return false;
        if (node.type === "html") return node.value;
        return undefined;
      },
    });
    assert.deepEqual(actual, source);
    const copy = /** @type {import('mdast').Blockquote} */ (actual.children[0]);
    assert.equal(getSourceId(copy), "s");
    assert.equal(getSourceId(copy.children[1]), "s");
    assert.notEqual(copy.children[0], nested.children[0]);
  });

  await t.test("should traverse nested containers and allow empty source trees", function () {
    const input = root({ type: "blockquote", children: [include("s"), include("empty")] });
    const actual = composeMdast(input, {
      sources: { s: root(paragraph("x")), empty: root() },
      resolve,
    });
    assert.deepEqual(actual, root({ type: "blockquote", children: [paragraph("x")] }));
  });

  await t.test(
    "should retain root and source child metadata, not source root metadata",
    function () {
      const input = root(include("s"));
      input.data = { original: { value: 1 } };
      const child = paragraph("x");
      child.data = { local: { value: 2 } };
      const source = root(child);
      source.data = { omitted: true };
      const actual = composeMdast(input, { sources: { s: source }, resolve });
      assert.deepEqual(actual.data, input.data);
      assert.notEqual(actual.data, input.data);
      assert.deepEqual(actual.children[0].data, child.data);
      assert.notEqual(actual.children[0].data, child.data);

      assert.equal(
        /** @type {{ omitted?: boolean } | undefined} */ (/** @type {unknown} */ (actual.data))
          ?.omitted,
        undefined,
      );
    },
  );

  await t.test("should ignore unused sources and accept own registry keys", function () {
    const sources = { ["__proto__"]: root(paragraph("yes")), unused: root() };
    Object.defineProperty(sources, "unused", {
      get() {
        throw new Error("unused");
      },
    });
    assert.deepEqual(
      composeMdast(root(include("__proto__")), { sources, resolve }),
      root(paragraph("yes")),
    );
    for (const key of ["unknown", "toString", "constructor"]) {
      assert.throws(() => composeMdast(root(include(key)), { sources: {}, resolve }), {
        message: `[mdast-util-compose] Source "${key}" was not found in the sources registry.`,
      });
    }
  });

  await t.test("should reject active cycles but permit diamond dependencies", function () {
    assert.throws(
      () =>
        composeMdast(root(include("intro")), {
          sources: { intro: root(include("note")), note: root(include("intro")) },
          resolve,
        }),
      /Circular source reference detected: intro -> note -> intro\./,
    );
    const sources = { a: root(include("c")), b: root(include("c")), c: root(paragraph("c")) };
    const actual = composeMdast(root(include("a"), include("b")), { sources, resolve });
    assert.deepEqual(actual, root(paragraph("c"), paragraph("c")));
    assert.notEqual(actual.children[0], actual.children[1]);
  });

  await t.test("should enforce limit boundaries with composition-local counters", function () {
    const input = root(include("a"));
    const sources = { a: root(include("b")), b: root(paragraph("x")), empty: root() };
    assert.throws(
      () => composeMdast(input, { sources, resolve, maxDepth: 1 }),
      /Maximum source depth/,
    );
    assert.throws(
      () => composeMdast(input, { sources, resolve, maxOccurrences: 1 }),
      /Maximum source occurrence count/,
    );
    assert.throws(
      () => composeMdast(input, { sources, resolve, maxNodes: 2 }),
      /Maximum node count/,
    );
    const options = { sources, resolve, maxDepth: 2, maxOccurrences: 2, maxNodes: 3 };
    assert.deepEqual(composeMdast(input, options), root(paragraph("x")));
    assert.deepEqual(composeMdast(input, options), root(paragraph("x")));
    assert.throws(
      () =>
        composeMdast(root(include("empty"), include("empty")), {
          sources,
          resolve,
          maxOccurrences: 1,
        }),
      /Maximum source occurrence count/,
    );
    assert.throws(
      () => composeMdast(root(paragraph("x")), { sources, resolve: () => false, maxNodes: 2 }),
      /Maximum node count/,
    );
    assert.deepEqual(
      composeMdast(root(include("empty")), { sources, resolve, maxNodes: 1 }),
      root(),
    );
  });

  await t.test("should reject invalid limits before calling the resolver", function () {
    for (const key of ["maxDepth", "maxOccurrences", "maxNodes"]) {
      for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(
          () =>
            composeMdast(root(paragraph("x")), {
              sources: {},
              resolve: () => assert.fail("resolver called"),
              [key]: value,
            }),
          /positive safe integer/,
        );
      }
    }
  });

  await t.test(
    "should reject invalid roots, nodes, children, and structural cycles",
    function () {
      const invalid = [
        null,
        {},
        { type: "paragraph", children: [] },
        { type: "root" },
        root(/** @type {RootContent} */ (/** @type {unknown} */ (null))),
        root(/** @type {RootContent} */ (/** @type {unknown} */ ({ type: "" }))),
        root(
          /** @type {RootContent} */ (
            /** @type {unknown} */ ({ type: "paragraph", children: 1 })
          ),
        ),
        root(/** @type {RootContent} */ (/** @type {unknown} */ (root()))),
      ];
      for (const tree of invalid) {
        assert.throws(
          () => composeMdast(/** @type {Root} */ (tree), { sources: {}, resolve }),
          /\[mdast-util-compose\]/,
        );
      }
      const node = { type: "blockquote", children: /** @type {unknown[]} */ ([]) };
      node.children.push(node);
      assert.throws(
        () =>
          composeMdast(root(/** @type {RootContent} */ (/** @type {unknown} */ (node))), {
            sources: {},
            resolve,
          }),
        /Circular AST children/,
      );
      assert.throws(
        () =>
          composeMdast(root(include("s")), {
            sources: { s: /** @type {Root} */ (/** @type {unknown} */ ({})) },
            resolve,
          }),
        /Expected an AST node/,
      );
    },
  );

  await t.test(
    "should preserve repeated structural nodes without overwriting occurrences",
    function () {
      const shared = { type: /** @type {const} */ ("blockquote"), children: [include("s")] };
      let calls = 0;
      const actual = composeMdast(root(shared, shared), {
        sources: { s: root(paragraph("x")) },
        resolve(node) {
          if (node.type === "html") return ++calls === 1 ? "s" : undefined;
          return undefined;
        },
      });
      assert.deepEqual(
        actual,
        root({ type: "blockquote", children: [paragraph("x")] }, shared),
      );
    },
  );

  await t.test(
    "should isolate shared structural nodes across skipped and expanded subtrees",
    function () {
      for (const reversed of [false, true]) {
        for (const included of [false, true]) {
          /** @type {import('mdast').Blockquote} */
          const shared = { type: "blockquote", children: [include("s")] };
          /** @type {import('mdast').Blockquote} */
          const skipped = { type: "blockquote", children: [shared] };
          const tree = reversed ? root(shared, skipped) : root(skipped, shared);
          const input = included ? root(include("outer")) : tree;
          let resolutions = 0;
          const actual = composeMdast(input, {
            sources: { outer: tree, s: root({ type: "thematicBreak" }) },
            resolve(node, sourceId) {
              if (node === skipped) return false;
              if (node === shared.children[0]) resolutions++;
              return resolve(node, sourceId);
            },
          });

          const preserved = /** @type {import('mdast').Blockquote} */ (
            actual.children[reversed ? 1 : 0]
          );
          const expanded = /** @type {import('mdast').Blockquote} */ (
            actual.children[reversed ? 0 : 1]
          );
          const child = /** @type {import('mdast').Blockquote} */ (preserved.children[0]);
          assert.equal(resolutions, 1);
          assert.deepEqual(preserved, skipped);
          assert.deepEqual(expanded.children, [{ type: "thematicBreak" }]);
          assert.notEqual(child, expanded);
          assert.notEqual(child, shared);
          assert.equal(getSourceId(preserved), included ? "outer" : undefined);
          assert.equal(getSourceId(child), included ? "outer" : undefined);
          assert.equal(getSourceId(child.children[0]), included ? "outer" : undefined);
          assert.equal(getSourceId(expanded), included ? "outer" : undefined);
          assert.equal(getSourceId(expanded.children[0]), "s");
          assert.equal(getSourceId(shared), undefined);
          expanded.children.push(paragraph("changed"));
          assert.deepEqual(child.children, [include("s")]);
          assert.deepEqual(shared.children, [include("s")]);
        }
      }
    },
  );

  await t.test(
    "should isolate repeated structural children within preserved subtrees",
    function () {
      const shared = paragraph("shared");
      const children = [shared, shared, shared];
      /** @type {import('mdast').Blockquote} */
      const first = { type: "blockquote", children };
      /** @type {import('mdast').Blockquote} */
      const second = { type: "blockquote", children };
      const actual = composeMdast(root(include("s")), {
        sources: { s: root(first, second) },
        resolve(node) {
          if (node.type === "blockquote") return false;
          if (node.type === "html") return node.value;
          return assert.fail("preserved descendant resolved");
        },
      });
      const a = /** @type {import('mdast').Blockquote} */ (actual.children[0]);
      const b = /** @type {import('mdast').Blockquote} */ (actual.children[1]);
      assert.deepEqual(actual, root(first, second));
      assert.notEqual(a.children, b.children);
      const occurrences = [...a.children, ...b.children];
      assert.equal(new Set(occurrences).size, 6);
      for (const node of occurrences) {
        assert.notEqual(node, shared);
        assert.equal(getSourceId(node), "s");
      }
      const copy = /** @type {Paragraph} */ (occurrences[0]);
      const text = /** @type {Text} */ (copy.children[0]);
      assert.equal(getSourceId(text), "s");
      text.value = "changed";
      for (const node of occurrences.slice(1)) assert.deepEqual(node, paragraph("shared"));
      assert.deepEqual(shared, paragraph("shared"));
    },
  );

  await t.test(
    "should propagate caller errors and reject invalid resolver results",
    function () {
      const error = new Error("caller");
      assert.throws(
        () =>
          composeMdast(root(paragraph("x")), {
            sources: {},
            resolve() {
              throw error;
            },
          }),
        error,
      );
      assert.throws(
        () =>
          composeMdast(root(paragraph("x")), {
            sources: {},
            resolve: () => /** @type {false} */ (/** @type {unknown} */ (true)),
          }),
        /Expected the resolver/,
      );
    },
  );
});
