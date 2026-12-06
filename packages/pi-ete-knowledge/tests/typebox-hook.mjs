/**
 * Module resolve hook for standalone tests: stubs "typebox" (used only for
 * tool parameter schemas, never executed in these tests) so index.ts can be
 * imported under plain node, which enforces the package's exports map.
 *
 *   node --import tests/typebox-hook.mjs tests/prompt-inject.mjs
 */
import { register } from "node:module";

register(
  "data:text/javascript,export async function resolve(specifier, context, nextResolve) { if (specifier === 'typebox') { return { url: 'data:text/javascript,export const Type = { Object: (s) => s, Optional: (s) => s, String: (o) => o, Number: (o) => o, Array: (s, o) => s, Boolean: (o) => o };', shortCircuit: true }; } return nextResolve(specifier, context); }",
);
