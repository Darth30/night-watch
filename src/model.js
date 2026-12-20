import { createLiveModel, functionModel } from "@future-agi/omega-core/testing";
import { rulesWriter } from "./agents/analyst.js";

export const RULES_MODEL_ID = "night-watch-rules";

export function requestText(request) {
  const users = (request.messages || []).filter((m) => m.role === "user");
  const last = users.at(-1);
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  return last.content.map((part) => part.text || "").join("\n");
}

export function createRulesModel() {
  return functionModel({
    id: RULES_MODEL_ID,
    respond: (request) => rulesWriter(requestText(request)),
  });
}

export function createModel(config) {
  if (config.liveModel) return createLiveModel(config.liveModel);
  return createRulesModel();
}
