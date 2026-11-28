#!/usr/bin/env node
// Lineage writer for non-Node pipelines; copy it into the game repo (stdlib only).
//   node gamevcs-append.mjs <repoRoot> '<record json>'   (or the JSON on stdin)
// Same lock protocol as gamedev-core's withAppendLock; LineageRecord is the full contract.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [repoRoot, json = NodeFS.readFileSync(0, "utf8")] = process.argv.slice(2);
if (!repoRoot) throw new Error("usage: gamevcs-append.mjs <repoRoot> '<record json>'");
const record = { inputs: [], outputs: [], ts: new Date().toISOString(), ...JSON.parse(json) };
for (const key of ["entity", "pipeline", "stage", "variant", "tool", "status", "by"]) {
  if (typeof record[key] !== "string" || record[key].length === 0)
    throw new Error(`missing ${key}`);
}
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(record.entity)) throw new Error("bad entity id");

const dir = NodePath.join(repoRoot, ".gamevcs", "lineage");
const file = NodePath.join(dir, `${record.entity}.jsonl`);
const lock = `${file}.lock`;
NodeFS.mkdirSync(dir, { recursive: true });
const deadline = Date.now() + 10_000;
for (;;) {
  try {
    NodeFS.closeSync(NodeFS.openSync(lock, "wx"));
    break;
  } catch {
    try {
      if (Date.now() - NodeFS.statSync(lock).mtimeMs > 30_000) NodeFS.rmSync(lock, { force: true });
    } catch {}
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${lock}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}
try {
  NodeFS.writeFileSync(file, `${JSON.stringify(record)}\n`, { flag: "a" });
} finally {
  NodeFS.rmSync(lock, { force: true });
}
