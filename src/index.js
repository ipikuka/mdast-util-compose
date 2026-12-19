/**
 * @typedef {import('mdast').Root} Root
 * @typedef {import('mdast').Nodes} MdastNode
 * @typedef {import('unist').Node} Node
 * @typedef {Node & {children?: Node[]}} TreeNode
 * @typedef {(node: Readonly<MdastNode>, sourceId: string | undefined) => string | undefined | false} Resolve
 *   Resolve a source occurrence from an original input node (read-only).
 * @typedef {object} Options
 * @property {Readonly<Record<string, Root>>} sources
 *   Source trees, keyed by source ID.
 * @property {Resolve} resolve
 *   Resolve a source occurrence, preserve a node, or preserve an entire subtree.
 * @property {number} [maxDepth=100]
 *   Maximum source expansion depth.
 * @property {number} [maxOccurrences=10000]
 *   Maximum number of source expansions.
 * @property {number} [maxNodes=100000]
 *   Maximum number of nodes in the composed tree, including its root.
 */

import { clone, fail, validateCloneGraph, validateRootClone } from "./clone.js";

/** @type {WeakMap<Node, string>} */
const sourceIds = new WeakMap();

const MAX_TOTAL_CLONE_ENTRIES = 5_000_000;

/**
 * Get the source ID of a node in a composed tree.
 * Root-origin nodes and nodes not created by source expansion have no source ID.
 *
 * @param {Node} node
 *   Node to look up.
 * @returns {string | undefined}
 *   Source ID, if any.
 */
export function getSourceId(node) {
  return sourceIds.get(node);
}

/**
 * @param {number} value
 * @param {string} name
 * @returns {number}
 */
function validateLimit(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw fail(`Expected ${name} to be a positive safe integer.`);
  }
  return value;
}

/**
 * @param {unknown} node
 * @returns {asserts node is TreeNode}
 */
function validateNode(node) {
  if (node === null || typeof node !== "object") {
    throw fail("Expected an AST node.");
  }
  const type = /** @type {{value?: unknown, enumerable?: boolean} | undefined} */ (
    Object.getOwnPropertyDescriptor(node, "type")
  );
  if (!type || !type.enumerable || typeof type.value !== "string" || type.value.length === 0) {
    throw fail("Expected an AST node with a non-empty string type.");
  }
  const children = /** @type {{value?: unknown, enumerable?: boolean} | undefined} */ (
    Object.getOwnPropertyDescriptor(node, "children")
  );
  if (
    "children" in node &&
    (!children || !children.enumerable || !Array.isArray(children.value))
  ) {
    throw fail("Expected an array of children.");
  }
}

/**
 * @param {unknown} tree
 * @returns {asserts tree is Root}
 */
function validateRoot(tree) {
  validateNode(tree);
  if (tree.type !== "root" || !Array.isArray(tree.children)) {
    throw fail("Expected an mdast root with an array of children.");
  }
}

/**
 * Validate structural children separately from arbitrary circular metadata.
 *
 * @param {TreeNode} root
 */
function validateStructure(root) {
  /** @type {Set<TreeNode>} */
  const active = new Set();
  /** @type {WeakSet<TreeNode>} */
  const complete = new WeakSet();
  /** @type {Array<{node: TreeNode, exit: boolean}>} */
  const stack = [{ node: root, exit: false }];
  while (stack.length) {
    const { node, exit } = /** @type {{node: TreeNode, exit: boolean}} */ (stack.pop());
    if (exit) {
      active.delete(node);
      complete.add(node);
      continue;
    }
    if (active.has(node)) throw fail("Circular AST children are not supported.");
    if (complete.has(node)) continue;
    validateNode(node);
    active.add(node);
    stack.push({ node, exit: true });
    if (node.children) {
      for (const child of node.children) {
        validateNode(child);
        if (child.type === "root") throw fail("Unexpected nested root node.");
        stack.push({ node: child, exit: false });
      }
    }
  }
}

/**
 * Clone an mdast root into an independent mutable tree.
 * Source identities are not transferred to the clone.
 *
 * @param {Root} tree
 *   Original tree.
 * @returns {Root}
 *   Cloned tree.
 */
export function cloneMdast(tree) {
  validateRoot(tree);
  const { entries, plain } = validateCloneGraph(tree);
  validateStructure(tree);
  return clone(tree, entries, undefined, plain);
}

/**
 * Compose independent mdast trees into one mutable tree.
 * The input trees are not modified. Each source occurrence is independently cloned.
 *
 * @param {Root} rootTree
 *   Root tree.
 * @param {Options} options
 *   Composition options.
 * @returns {Root}
 *   Composed tree.
 */
export function composeMdast(rootTree, options) {
  const { sources, resolve } = options;
  const maxDepth = validateLimit(
    options.maxDepth === undefined ? 100 : options.maxDepth,
    "maxDepth",
  );
  const maxOccurrences = validateLimit(
    options.maxOccurrences === undefined ? 10_000 : options.maxOccurrences,
    "maxOccurrences",
  );
  const maxNodes = validateLimit(
    options.maxNodes === undefined ? 100_000 : options.maxNodes,
    "maxNodes",
  );
  /** @type {string[]} */
  const active = [];
  // Valid only for the current call: inputs and the resolver must be read-only.
  /** @type {WeakMap<Root, {entries: number, plain: boolean}>} */
  const validated = new WeakMap();
  let occurrences = 0;
  let nodes = 0;
  let totalCloneEntries = 0;

  /**
   * @param {number} entries
   */
  function account(entries) {
    totalCloneEntries += entries;
    if (totalCloneEntries > MAX_TOTAL_CLONE_ENTRIES) {
      throw fail(
        `Composition exceeds the maximum total number of clone data entries (${MAX_TOTAL_CLONE_ENTRIES}).`,
      );
    }
  }

  function countNode() {
    if (++nodes > maxNodes) throw fail(`Maximum node count (${maxNodes}) exceeded.`);
  }

  /**
   * @param {Root} tree
   */
  function validateTree(tree) {
    let validation = validated.get(tree);
    if (validation === undefined) {
      validateRoot(tree);
      const { entries, plain } = validateCloneGraph(tree.children);
      validateStructure(tree);
      validation = { entries, plain };
      validated.set(tree, validation);
    }
    return validation;
  }

  function validateCompositionRoot() {
    validateRoot(rootTree);
    const children = validateCloneGraph(rootTree.children);
    validateStructure(rootTree);
    validated.set(rootTree, { entries: children.entries, plain: children.plain });
    return validateRootClone(rootTree, children);
  }

  /**
   * @typedef {{kind: 'node', children: Plan[] | undefined, preserve: boolean, original: TreeNode} | {kind: 'source', tree: Root, sourceId: string, children: Plan[], entries: number, plain: boolean}} Plan
   */

  /**
   * Count preserved subtrees, including nodes skipped by the resolver.
   * @param {TreeNode} node
   */
  function countSubtree(node) {
    const stack = [node];
    while (stack.length) {
      const current = /** @type {TreeNode} */ (stack.pop());
      countNode();
      if (current.children) {
        for (const child of current.children) stack.push(child);
      }
    }
  }

  /**
   * Plan expansion before allocating output clones. Use original node identities.
   * @param {TreeNode} node
   * @param {string | undefined} sourceId
   * @returns {Plan}
   */
  function plan(node, sourceId) {
    const result = resolve(/** @type {MdastNode} */ (node), sourceId);
    if (typeof result === "string") {
      if (!Object.hasOwn(sources, result)) {
        throw fail(`Source "${result}" was not found in the sources registry.`);
      }
      if (active.includes(result)) {
        throw fail(`Circular source reference detected: ${[...active, result].join(" -> ")}.`);
      }
      if (active.length >= maxDepth) throw fail(`Maximum source depth (${maxDepth}) exceeded.`);
      if (++occurrences > maxOccurrences) {
        throw fail(`Maximum source occurrence count (${maxOccurrences}) exceeded.`);
      }
      const tree = sources[result];
      const { entries, plain } = validateTree(tree);
      account(entries);
      active.push(result);
      const children = tree.children.map((child) => plan(child, result));
      active.pop();
      return { kind: "source", tree, sourceId: result, children, entries, plain };
    }
    if (result === false) {
      countSubtree(node);
      return { kind: "node", original: node, children: undefined, preserve: true };
    }
    if (result !== undefined)
      throw fail("Expected the resolver to return a string, undefined, or false.");
    countNode();
    return {
      kind: "node",
      original: node,
      preserve: false,
      children: node.children?.map((child) => plan(child, sourceId)),
    };
  }

  /**
   * Claim a structural occurrence, cloning from the original if its copy is
   * already used by another occurrence.
   *
   * @param {TreeNode} original
   * @param {TreeNode} copy
   * @param {string | undefined} sourceId
   * @param {WeakSet<Node>} used
   * @returns {TreeNode}
   */
  function claimNode(original, copy, sourceId, used) {
    if (used.has(copy)) copy = clone(original, undefined, account);
    used.add(copy);
    if (sourceId !== undefined) sourceIds.set(copy, sourceId);
    return copy;
  }

  /**
   * Preserve a subtree without resolving its descendants, while isolating
   * structural occurrences shared with other parts of the tree.
   *
   * @param {TreeNode} original
   * @param {TreeNode} copy
   * @param {string | undefined} sourceId
   * @param {WeakSet<Node>} used
   * @returns {TreeNode}
   */
  function preserveSubtree(original, copy, sourceId, used) {
    copy = claimNode(original, copy, sourceId, used);
    if (copy.children) {
      const children = copy.children;
      const originals = /** @type {Node[]} */ (original.children);
      let output = children;
      for (let index = 0; index < children.length; index++) {
        const child = preserveSubtree(originals[index], children[index], sourceId, used);
        if (child !== children[index]) {
          // Do not mutate an array that another structural occurrence may share.
          if (output === children) output = children.slice();
          output[index] = child;
        }
      }
      copy.children = output;
    }
    return copy;
  }

  /**
   * @param {Plan[]} plans
   * @param {Node[]} copies
   * @param {string | undefined} sourceId
   * @param {WeakSet<Node>} used
   * @returns {Node[]}
   */
  function assemble(plans, copies, sourceId, used) {
    /** @type {Node[]} */
    const output = [];
    for (let index = 0; index < plans.length; index++) {
      const entry = plans[index];
      if (entry.kind === "source") {
        const expanded = assemble(
          entry.children,
          clone(entry.tree.children, entry.entries, account, entry.plain),
          entry.sourceId,
          new WeakSet(),
        );
        for (const child of expanded) output.push(child);
        continue;
      }
      if (entry.preserve) {
        output.push(preserveSubtree(entry.original, copies[index], sourceId, used));
        continue;
      }
      const copy = claimNode(entry.original, copies[index], sourceId, used);
      if (entry.children) {
        copy.children = assemble(
          entry.children,
          /** @type {Node[]} */ (copy.children),
          sourceId,
          used,
        );
      }
      output.push(copy);
    }
    return output;
  }

  const { entries: rootEntries, plain: rootPlain } = validateCompositionRoot();
  account(rootEntries);
  countNode();
  const plans = rootTree.children.map((child) => plan(child, undefined));
  const result = clone(rootTree, rootEntries, account, rootPlain);
  result.children = /** @type {Root['children']} */ (
    assemble(plans, result.children, undefined, new WeakSet())
  );
  return result;
}
