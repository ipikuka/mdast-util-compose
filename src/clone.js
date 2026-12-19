const MAX_CLONE_DEPTH = 512;
const MAX_CLONE_ENTRIES = 1_000_000;

const objectPrototype = /** @type {{prototype: object}} */ (Object).prototype;
const retryRootValidation = Symbol();

/**
 * @typedef {object} CloneValidation
 * @property {unknown} value
 * @property {number} entries
 * @property {number} maxDepth
 * @property {WeakSet<object>} seen
 * @property {boolean} plain
 *   Whether the graph consists only of primitives, arrays and plain objects.
 */

/**
 * @param {string} message
 * @returns {Error}
 */
export function fail(message) {
  return new Error(`[mdast-util-compose] ${message}`);
}

/**
 * Validate clone-relevant data without invoking enumerable own accessors.
 * This is an isolation check, not a sandbox for hostile JavaScript objects.
 *
 * @param {unknown} value
 * @param {number} [maxDepth=MAX_CLONE_DEPTH]
 * @param {number} [maxEntries=MAX_CLONE_ENTRIES]
 * @returns {number}
 *   Number of entries visited in this clone graph.
 */
export function validateClone(
  value,
  maxDepth = MAX_CLONE_DEPTH,
  maxEntries = MAX_CLONE_ENTRIES,
) {
  return validateCloneGraph(value, maxDepth, maxEntries).entries;
}

/**
 * Validate one graph and retain its validation result for the current call.
 *
 * @param {unknown} value
 * @param {number} [maxDepth=MAX_CLONE_DEPTH]
 * @param {number} [maxEntries=MAX_CLONE_ENTRIES]
 * @returns {CloneValidation}
 */
export function validateCloneGraph(
  value,
  maxDepth = MAX_CLONE_DEPTH,
  maxEntries = MAX_CLONE_ENTRIES,
) {
  return inspectClone(value, maxDepth, maxEntries);
}

/**
 * @param {unknown} value
 * @param {number} maxDepth
 * @param {number} maxEntries
 * @param {CloneValidation} [reuse]
 * @returns {CloneValidation}
 */
function inspectClone(value, maxDepth, maxEntries, reuse) {
  /** @type {WeakSet<object>} */
  const seen = new WeakSet();
  let entries = 0;
  let deepest = 0;
  let plain = reuse ? reuse.plain : true;
  /** @type {Array<{value: unknown, depth: number}>} */
  const pending = [{ value, depth: 0 }];

  /** @param {string} message @returns {never} */
  function invalid(message) {
    throw reuse ? retryRootValidation : fail(message);
  }

  /**
   * @param {unknown} child
   * @param {number} depth
   */
  function add(child, depth) {
    entries++;
    if (entries > maxEntries) {
      invalid("Clone data exceeds the maximum number of entries.");
    }
    pending.push({ value: child, depth });
  }

  while (pending.length) {
    const item = /** @type {{value: unknown, depth: number}} */ (pending.pop());
    const { value: current, depth } = item;
    if (typeof current === "function" || typeof current === "symbol") {
      invalid("Clone data contains a function or symbol value.");
    }
    if (current === null || typeof current !== "object" || seen.has(current)) {
      continue;
    }
    if (depth > maxDepth) {
      invalid("Clone data exceeds the maximum nesting depth.");
    }
    if (reuse && reuse.seen.has(current)) {
      throw retryRootValidation;
    }
    if (depth > deepest) deepest = depth;
    seen.add(current);
    if (!Array.isArray(current) && Object.getPrototypeOf(current) !== objectPrototype) {
      plain = false;
    }

    const children = reuse && current === value ? reuse : undefined;
    // Inspect descriptors before reading any data properties.
    for (const key of Object.keys(current)) {
      const descriptor = /** @type {{value?: unknown}} */ (
        Object.getOwnPropertyDescriptor(current, key)
      );
      if (!("value" in descriptor)) {
        invalid(`Clone data contains an enumerable accessor property "${key}".`);
      }
      if (children && key === "children" && descriptor.value === children.value) {
        // The root's own children edge still contributes one entry.
        entries += children.entries + 1;
        if (entries > maxEntries) {
          invalid("Clone data exceeds the maximum number of entries.");
        }
      } else {
        add(descriptor.value, depth + 1);
      }
    }

    // Native structuredClone also serializes the contents of built-in collections.
    if (current instanceof Map) {
      for (const [key, child] of /** @type {Map<unknown, unknown>} */ (current)) {
        add(key, depth + 1);
        add(child, depth + 1);
      }
    } else if (current instanceof Set) {
      for (const child of /** @type {Set<unknown>} */ (current)) {
        add(child, depth + 1);
      }
    }
    if (objectPrototype.toString.call(current) === "[object SharedArrayBuffer]") {
      invalid("Clone data contains a SharedArrayBuffer.");
    }
    if (
      ArrayBuffer.isView(current) &&
      objectPrototype.toString.call(current.buffer) === "[object SharedArrayBuffer]"
    ) {
      invalid("Clone data contains a shared-memory-backed view.");
    }
    // Error causes can be cloned even when non-enumerable.
    if (current instanceof Error) {
      const cause = /** @type {{value?: unknown, enumerable?: boolean} | undefined} */ (
        Object.getOwnPropertyDescriptor(current, "cause")
      );
      if (cause && !cause.enumerable) {
        if (!("value" in cause)) {
          invalid("Clone data contains an accessor error cause.");
        }
        add(cause.value, depth + 1);
      }
    }
  }
  return { value, entries, maxDepth: deepest, seen, plain };
}

/**
 * Reuse a validated children graph for a complete root validation when safe.
 * Shared/circular metadata can change first-visit depths and entry counts, so
 * fall back to the original full scan when reuse cannot reproduce it exactly.
 *
 * @param {unknown} root
 * @param {CloneValidation} children
 * @returns {CloneValidation}
 */
export function validateRootClone(root, children) {
  if (children.maxDepth < MAX_CLONE_DEPTH) {
    try {
      return inspectClone(root, MAX_CLONE_DEPTH, MAX_CLONE_ENTRIES, children);
    } catch (cause) {
      if (cause !== retryRootValidation) throw cause;
      // Preserve the full root scan's diagnostics and traversal semantics.
    }
  }
  return validateCloneGraph(root);
}

/**
 * @template Value
 * @param {Value} value
 * @param {number} [entries]
 *   Already validated and budgeted entry count, when available.
 * @param {(entries: number) => void} [account]
 *   Account for an unplanned clone or a positive post-clone count difference.
 * @param {boolean} [plain=false]
 *   Whether the already validated value contains only plain data.
 * @returns {Value}
 */
export function clone(value, entries, account, plain = false) {
  try {
    if (entries === undefined) {
      ({ entries, plain } = validateCloneGraph(value));
      account?.(entries);
    }
    const result = structuredClone(value);
    // A native clone of validated plain data cannot introduce other data.
    if (plain) return result;
    // Also inspect the clone: native types can carry data outside enumerable properties.
    const clonedEntries = validateClone(result);
    if (clonedEntries > entries) account?.(clonedEntries - entries);
    return result;
  } catch (cause) {
    throw new Error(`[mdast-util-compose] Unable to clone AST data: ${String(cause)}`, {
      cause,
    });
  }
}
