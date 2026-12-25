import { createContext } from "react";
import { textLimits } from "../../shared/board-graph.js";

// How long a body and a memo may run, as the owner set it (FCV-115); the defaults until the server has answered.
export const TextLimits = createContext({ body: textLimits.body, memo: textLimits.memo });

export async function readTextLimits() {
  const response = await fetch("/api/settings");
  if (!response.ok) throw new Error(response.statusText);
  return (await response.json()).textLimits;
}

export async function saveTextLimits(limits) {
  const response = await fetch("/api/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ textLimits: limits }),
  });
  if (!response.ok) throw new Error(response.statusText);
  return (await response.json()).textLimits;
}
