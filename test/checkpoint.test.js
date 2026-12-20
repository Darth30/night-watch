import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createCheckpointStore } from "../src/checkpoint.js";
import { readJsonl } from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

test("save writes checkpoint.json and appends history", () => {
  const dir = tmpDir();
  const store = createCheckpointStore(dir);
  store.save("c1", { superstep: 1 });
  store.save("c1", { superstep: 2 });
  assert.deepEqual(store.load("c1"), { superstep: 2 });
  assert.equal(readJsonl(store.history).length, 2);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["checkpoint.json", "checkpoints.jsonl"]);
  cleanup(dir);
});

test("load returns null for other cycle, missing file, and after clear", () => {
  const dir = tmpDir();
  const store = createCheckpointStore(dir);
  assert.equal(store.load("c1"), null);
  store.save("c1", { superstep: 1 });
  assert.equal(store.load("c2"), null);
  store.clear();
  assert.equal(store.load("c1"), null);
  cleanup(dir);
});
