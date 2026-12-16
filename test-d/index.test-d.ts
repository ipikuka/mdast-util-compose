import { expectType, expectError } from "tsd";
import type { Root, Nodes } from "mdast";
import { cloneMdast, composeMdast, getSourceId } from "../src/index.js";
import type { Options, Resolve } from "../src/index.js";

const root: Root = { type: "root", children: [] };
const resolve: Resolve = (node, sourceId) => {
  expectType<Readonly<Nodes>>(node);
  expectType<string | undefined>(sourceId);
  if (node.type === "html") return node.value;
  if (node.type === "blockquote") return false;
  return undefined;
};
const options: Options = { sources: { intro: root }, resolve };
expectType<Root>(composeMdast(root, options));
expectType<string | undefined>(getSourceId(root));
expectError(composeMdast(root, { sources: new Map(), resolve }));
expectError(composeMdast(root, { sources: {}, resolve: () => true }));
expectError(composeMdast(root, { sources: {}, resolve, rootId: "root" }));

expectType<Root>(cloneMdast(root));
expectError(cloneMdast({ type: "paragraph", children: [] }));
expectError(cloneMdast(root, {}));
