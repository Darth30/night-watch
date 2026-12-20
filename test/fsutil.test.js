import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  appendJsonl,
  readJson,
  readJsonl,
  removeFile,
  writeJsonAtomic,
} from "../src/fsutil.js";
import { cleanup, tmpDir } from "./helpers.js";

test("writeJsonAtomic creates dirs, overwrites, and leaves no temp file", () => {
  const dir = tmpDir();
  const file = path.join(dir, "a", "b.json");
  writeJsonAtomic(file, { v: 1 });
  writeJsonAtomic(file, { v: 2 });
  assert.deepEqual(readJson(file), { v: 2 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["b.json"]);
  cleanup(dir);
});

test("readJson returns fallback for missing file and throws on bad JSON", () => {
  const dir = tmpDir();
  assert.equal(readJson(path.join(dir, "none.json")), null);
  assert.deepEqual(readJson(path.join(dir, "none.json"), []), []);
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{nope");
  assert.throws(() => readJson(bad));
  cleanup(dir);
});

test("jsonl append and read, missing file is empty, removeFile is idempotent", () => {
  const dir = tmpDir();
  const file = path.join(dir, "x.jsonl");
  assert.deepEqual(readJsonl(file), []);
  appendJsonl(file, { n: 1 });
  appendJsonl(file, { n: 2 });
  assert.deepEqual(readJsonl(file), [{ n: 1 }, { n: 2 }]);
  removeFile(file);
  removeFile(file);
  assert.equal(fs.existsSync(file), false);
  cleanup(dir);
});
