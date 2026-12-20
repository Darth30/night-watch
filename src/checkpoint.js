import path from "node:path";
import { appendJsonl, readJson, removeFile, writeJsonAtomic } from "./fsutil.js";

export function createCheckpointStore(stateDir) {
  const file = path.join(stateDir, "checkpoint.json");
  const history = path.join(stateDir, "checkpoints.jsonl");

  function save(cycleId, checkpoint) {
    const record = { cycleId, checkpoint };
    writeJsonAtomic(file, record);
    appendJsonl(history, record);
    return record;
  }

  function load(cycleId) {
    const record = readJson(file);
    if (!record || record.cycleId !== cycleId) return null;
    return record.checkpoint;
  }

  function clear() {
    removeFile(file);
  }

  return { file, history, save, load, clear };
}
