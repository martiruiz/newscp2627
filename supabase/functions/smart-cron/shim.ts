// pipeline/library/smart-ai.mjs is Node code: the two globals it uses (imported before it)
import process from "node:process";
import { Buffer } from "node:buffer";
// deno-lint-ignore no-explicit-any
const g = globalThis as any;
g.process ??= process;
g.Buffer ??= Buffer;
