const MAX_CLONE_DEPTH = 512;
const MAX_CLONE_ENTRIES = 1_000_000;

const objectPrototype = /** @type {{prototype: object}} */ (Object).prototype;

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
  /** @type {WeakSet<object>} */
  const seen = new WeakSet();
  let entries = 0;
  /** @type {Array<{value: unknown, depth: number}>} */
  const pending = [{ value, depth: 0 }];

  /**
   * @param {unknown} child
   * @param {number} depth
   */
  function add(child, depth) {
    entries++;
    if (entries > maxEntries) {
      throw fail("Clone data exceeds the maximum number of entries.");
    }
    pending.push({ value: child, depth });
  }

  while (pending.length) {
    const item = /** @type {{value: unknown, depth: number}} */ (pending.pop());
    const { value: current, depth } = item;
    if (typeof current === "function" || typeof current === "symbol") {
      throw fail("Clone data contains a function or symbol value.");
    }
    if (current === null || typeof current !== "object" || seen.has(current)) {
      continue;
    }
    if (depth > maxDepth) {
      throw fail("Clone data exceeds the maximum nesting depth.");
    }
    seen.add(current);

    // Inspect descriptors before reading any data properties.
    for (const key of Object.keys(current)) {
      const descriptor = /** @type {{value?: unknown}} */ (
        Object.getOwnPropertyDescriptor(current, key)
      );
      if (!("value" in descriptor)) {
        throw fail(`Clone data contains an enumerable accessor property "${key}".`);
      }
      add(descriptor.value, depth + 1);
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
      throw fail("Clone data contains a SharedArrayBuffer.");
    }
    if (
      ArrayBuffer.isView(current) &&
      objectPrototype.toString.call(current.buffer) === "[object SharedArrayBuffer]"
    ) {
      throw fail("Clone data contains a shared-memory-backed view.");
    }
    // Error causes can be cloned even when non-enumerable.
    if (current instanceof Error) {
      const cause = /** @type {{value?: unknown, enumerable?: boolean} | undefined} */ (
        Object.getOwnPropertyDescriptor(current, "cause")
      );
      if (cause && !cause.enumerable) {
        if (!("value" in cause)) {
          throw fail("Clone data contains an accessor error cause.");
        }
        add(cause.value, depth + 1);
      }
    }
  }
  return entries;
}

/**
 * @template Value
 * @param {Value} value
 * @param {number} [entries]
 *   Already validated and budgeted entry count, when available.
 * @param {(entries: number) => void} [account]
 *   Account for an unplanned clone or a positive post-clone count difference.
 * @returns {Value}
 */
export function clone(value, entries, account) {
  try {
    if (entries === undefined) {
      entries = validateClone(value);
      account?.(entries);
    }
    const result = structuredClone(value);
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
