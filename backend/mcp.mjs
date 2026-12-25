// The MCP server (FCV-021): a second listener in the backend process, so claude.ai can read and edit
// boards. It shares the project lock, the sidecar queues and the event registry with the API, and never
// mounts /api. Stateless streamable HTTP: a new server and transport per POST, no session ids. Every
// request on /mcp carries a bearer that FronyAuth must call active (backend/mcp-auth.mjs), except in local
// mode, where /mcp sits on the UI's loopback port instead (FCV-092).
import express from "express";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { readdir } from "node:fs/promises";
import packageInfo from "../package.json" with { type: "json" };
import { emptyBoard, validateBoard } from "../shared/board.mjs";
import { removeElements, textLimitRange, textLimits, updateContent } from "../shared/board-graph.js";
import { boardUnits, changedUnits, describeUnit, unitElement } from "../shared/board-merge.js";
import {
  finalCandidates, isNodeId, locate, retrievalCode, setFiles, summary,
} from "../shared/image-set.mjs";
import { isSnapshotId, listHistory, readSnapshot } from "./board-history.mjs";
import { idsStartingWith, isFileId, list as listFiles, maxUploadBytes, meta as fileMeta, read as readFileBytes } from "./file-store.mjs";
import { generationFields, imageNameLimit, validateImageInput, validateImageName } from "../shared/image-meta.mjs";
import { readSet, updateSet } from "./image-sets.mjs";
import { AuthUnavailable, createVerifier } from "./mcp-auth.mjs";
import { applyChanges, bodyView, copyElements, counts, editDescription, findImages, findText, readView } from "./mcp-edit.mjs";
import { headingKey, headingTally, headingsOf } from "../shared/markdown-sections.mjs";
import { refProblems } from "../shared/node-refs.mjs";
import { fingerprint, handOut, recall, seenOf, unreadRevision, unseen } from "./read-revisions.mjs";
import { lockedElements } from "./element-locks.mjs";
import { ownerView } from "./owner-views.mjs";
import { errorFields, log, newLogId, shortRevision, withLogContext } from "./log.mjs";

export const instructions = "FronyCanvas is the owner's story-planning canvas: projects hold canvases of nodes " +
  "(title, Markdown body, image), containers that group nodes, and edges between them, each with a type and " +
  "key-value properties. Ids come from list_projects and read_canvas, never from the person. Every edit carries " +
  "the revision you read and is refused only over what changed since or you have not read. Call help first.";

const descriptionLimit = 20_000;

// ---------------------------------------------------------------------------------------------------
// Errors: every failed call answers { code, message, retryable, next_tool } as JSON text with isError.

const statusCodes = { 400: "bad_request", 404: "not_found", 409: "conflict", 412: "stale_revision", 413: "too_large" };
// code -> [retryable, next tool, English message]; a null message keeps the error's own (built in English here).
// Tools a client may still list from before they were removed, and what to do instead.
const removedTools = {
  pick_image_candidate: "pick_image_candidate was removed in 0.13: drafts are no longer focused or shortlisted. Ask the owner which draft to refine, and call list_image_candidates to see the candidates.",
};

const errorTable = {
  stale_revision: [true, "read_canvas", "This revision cannot be compared with the canvas now (read over an hour ago or before the server restarted, or it came from the version history). Call read_canvas, with bodies: [ids] naming every node whose body you will replace whole, redo the change on what it shows, then call again with its revision."],
  edit_conflict: [true, "read_canvas", null],
  not_read: [true, "read_canvas", null],
  node_locked: [true, "edit_canvas", null],
  not_found: [false, "list_projects", "There is no such project or canvas. Call list_projects for the current ids."],
  conflict: [false, "list_projects", "This project or canvas is in the trash; it can only be restored in the FronyCanvas app. Pick another one from list_projects."],
  invalid_board: [false, "list_canvas_versions", "This canvas's stored board is damaged and cannot be read. An earlier version may be restored with restore_canvas_version."],
  legacy_canvas: [false, "list_projects", "This canvas is still an old Excalidraw drawing without a board; it becomes readable once it has been opened and saved in the FronyCanvas app. Pick another canvas from list_projects."],
  node_not_found: [false, "read_canvas", "There is no such node on the stored canvas. Call read_canvas for its node ids."],
  snapshot_not_found: [false, "list_canvas_versions", "This canvas has no such version. Call list_canvas_versions for the version ids."],
  file_not_found: [false, "list_image_candidates", "This project has no such image file. Take file ids from list_image_candidates or read_canvas."],
  file_ambiguous: [false, "list_image_candidates", "More than one image file of this project starts with these characters. Give more of the file id, or all 64 characters."],
  unknown_file: [false, "list_image_candidates", "That file is not one of this node's image candidates. Call list_image_candidates for the node's files."],
  has_refines: [false, "list_image_candidates", "This Retrieval image has Refine images, so it cannot be removed until they are; images are removed in the FronyCanvas app. Call list_image_candidates to see them."],
  duplicate: [false, "list_image_candidates", "That image is already a candidate of this node."],
  invalid_image: [false, "add_image_candidate", "The picture could not be read, so nothing was saved: data must be the image file's bytes in base64 on one line, without line breaks or a data: prefix, mime_type its real format (image/png, image/jpeg, image/webp or image/gif), and the file at most 32 MiB."],
  invalid_image_details: [false, "add_image_candidate", "generation or extra was refused, so nothing was saved: generation takes only the keys in this tool's inputSchema (createdAt as an ISO 8601 date and time, for example 2026-12-21T08:30:00Z), and extra at most 50 keys of up to 60 characters, each a string of up to 2000 characters, a number or true/false."],
  invalid_set: [false, "list_image_candidates", "The node's stored candidate list is damaged and was not changed."],
  invalid_name: [false, "rename_image", "An image name is one line of at most 100 characters. Shorten it and call rename_image again."],
  invalid_request: [false, "help", "The request was not valid for this tool."],
  invalid_change: [false, "read_canvas", null],
  description_changed: [true, "read_project", "The project description changed since your revision, so the whole-text replacement was not saved. Call read_project for the current text and revision, redo the change on it (or send edits, which apply to the text as it is now), then call again."],
  description_locked: [true, "edit_project_description", null],
  no_free_space: [false, "read_canvas", null],
  text_not_found: [false, "find_text", null],
  text_ambiguous: [false, "find_text", null],
  text_too_long: [false, "edit_canvas", null],
  unknown_node: [false, "read_canvas", null],
  invalid_arguments: [false, "help", null],
  unknown_tool: [false, "help", null],
  bad_request: [false, "read_canvas", "The change was refused because the canvas would not be valid (a text may be too long). Call read_canvas and try a smaller change."],
  too_large: [false, "read_canvas", "The canvas would be larger than a canvas may be."],
};

// Maps any thrown error (or a known code) to the error object a tool answers with.
export function toolError(error, tool) {
  let code = typeof error?.code === "string" && /^[a-z][a-z_]*$/.test(error.code) ? error.code : undefined;
  if (error?.code === "ENOENT") code = "not_found";
  code ??= statusCodes[error?.status];
  if (!code || !errorTable[code]) {
    if (code) return { code, message: "The server refused the request.", retryable: false, next_tool: "help" };
    log("mcp", "internal_error", errorFields(error), "error");
    return { code: "internal", message: "The server could not read or write its files. Try the same call again.", retryable: true, next_tool: tool ?? "help" };
  }
  const [retryable, next, message] = errorTable[code];
  return { code, message: message ?? String(error.message), retryable, next_tool: error.redo ? tool ?? next : next, ...error.details };
}

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const errorResult = (error, tool) => ({ ...text(toolError(error, tool)), isError: true });
const failWith = (code, message, details) => { throw Object.assign(new Error(message ?? code), { code, details }); };

// A read with `locked_by: "owner"` on each element the owner is editing in the app now (FCV-042).
function lockedView(canvas, view) {
  const locked = lockedElements(canvas);
  if (!locked.size) return view;
  const mark = (list) => list?.map((item) => locked.has(item.id) ? { ...item, locked_by: "owner" } : item);
  return Object.fromEntries(Object.entries(view).map(([key, value]) =>
    [key, ["nodes", "containers", "edges", "matches"].includes(key) ? mark(value) : value]));
}

// Unit keys (shared/board-merge.js) as [{ id, parts }] per element, the start under id null; at most 100.
function byElement(keys) {
  const grouped = new Map();
  for (const key of keys) {
    const { id, part } = describeUnit(key);
    if (!grouped.has(id)) grouped.set(id, new Set());
    grouped.get(id).add(part);
  }
  return [...grouped].slice(0, 100).map(([id, parts]) => ({ id, parts: [...parts] }));
}

// Refuses a write that would change an element the owner is editing in the app (FCV-042).
function refuseLocked(canvas, keys) {
  const locked = lockedElements(canvas);
  const hits = [...new Set(keys.map(unitElement).filter((id) => locked.has(id)))];
  if (!hits.length) return;
  // The lock lasts as long as the owner edits, often a moment: a short wait is the better hint (FCV-045).
  const wait = Math.min(5, Math.max(...hits.map((id) => locked.get(id))));
  log("mcp", "refused_locked", { elements: hits, retry_after: wait }, "warn");
  failWith("node_locked", `The owner is editing ${hits.join(", ")} in the app right now, so nothing was saved. Call again in about ${wait} seconds (the lock lasts while they keep editing), or leave those elements out of this call; changes to other elements can go now.`, {
    locked: hits.map((id) => ({ id, locked_by: "owner", retry_after: locked.get(id) })), retry_after: wait,
  });
}

// What a refusal shows of the parts it is about, up to this many characters: whole elements' parts only (FCV-112).
const shownLimit = 8_000;
// Parts no read shows, so nothing to show the caller again: they count as seen once named.
const hiddenParts = new Set(["style", "memo", "choices"]);

// The named parts of an element as read_canvas shows them, null for one that is empty now.
function partsNow(view, id, parts) {
  if (id === null) return { id, start: view.start };
  const element = [...view.nodes, ...view.containers, ...view.edges].find((item) => item.id === id);
  if (!element) return null;
  if (parts.has("exists")) return element;
  const now = { id };
  for (const part of parts) {
    if (part === "geometry") for (const field of ["x", "y", "width", "height"]) now[field] = element[field];
    else if (part === "nodes") now.children = element.children;
    else if (part === "end") now.end = view.ends.includes(id);
    else if (!hiddenParts.has(part)) now[part] = element[part] ?? null;
  }
  return now;
}

// Refuses a write over what its caller has not seen: `changed` units someone else changed since (edit_conflict) and
// `unread` ones it was never shown (not_read). The error carries those parts as they are now and a revision on which
// they count as seen, so the change can be redone without another read; what does not fit stays unseen (FCV-112).
function refuseUnseen(canvas, { board, stored, now, seen }, changed, unread = []) {
  const view = readView(board);
  const next = new Map(seen);
  const current = [];
  let room = shownLimit;
  let complete = true;
  const grouped = new Map();
  for (const key of [...changed, ...unread]) {
    const { id } = describeUnit(key);
    grouped.set(id, [...(grouped.get(id) ?? []), key]);
  }
  for (const [id, keys] of grouped) {
    const shown = partsNow(view, id, new Set(keys.map((key) => describeUnit(key).part)));
    const length = shown ? JSON.stringify(shown).length : 0;
    if (length > room) {
      complete = false;
      continue;
    }
    room -= length;
    if (shown && Object.keys(shown).length > 1) current.push(shown);
    for (const key of keys) {
      if (now.has(key)) next.set(key, now.get(key));
      else next.delete(key);
    }
  }
  const code = changed.length ? "edit_conflict" : "not_read";
  const conflicts = byElement(changed.length ? changed : unread);
  log("mcp", changed.length ? "refused_conflict" : "refused_unread", { conflicts: conflicts.map(({ id, parts }) => `${id ?? "start"}:${parts.join("+")}`) }, "warn");
  const list = conflicts.map(({ id, parts }) => `${id ?? "start"} (${parts.join(", ")})`).join("; ");
  const why = changed.length
    ? `Someone else (the owner in the app, or another AI) changed what this edit also changes, and you have not read it since: ${list}.`
    : `This edit replaces whole what your revision did not show you: ${list}.`;
  const redo = "Redo the change on what current shows, keeping what is new there, then call again with this answer's revision.";
  const rest = "Some of it is too long to show here: call read_canvas with bodies: [those node ids] and known_revision: this answer's revision, redo the change on what it shows, then call again with the revision it returns.";
  const gone = "It is not on the canvas any more: call read_canvas if the change still matters elsewhere, or leave it out and call again with this answer's revision.";
  throw Object.assign(new Error(`${why} Nothing was saved. ${!complete ? rest : current.length ? redo : gone}`), {
    code, redo: complete && current.length > 0,
    details: { conflicts, current, canvas_id: canvas.split("/")[1], revision: handOut(canvas, stored, now, next) },
  });
}

// ---------------------------------------------------------------------------------------------------
// Argument checks: the subset of JSON Schema the tool schemas below use. The first problem names its path.

const typeOf = (value) => value === null ? "null" : Array.isArray(value) ? "array"
  : Number.isInteger(value) ? "integer" : typeof value;

export function schemaError(schema, value, path = "") {
  const types = [schema.type].flat();
  const actual = typeOf(value);
  if (schema.type && !types.includes(actual) && !(actual === "integer" && types.includes("number"))) {
    return `${path || "arguments"} must be ${types.join(" or ")}`;
  }
  if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.join(", ")}`;
  if (actual === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${path} must not be empty`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${path} has more than ${schema.maxLength} characters`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path} is not in the right form (${schema.pattern})`;
  }
  if (actual === "integer" || actual === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} must be at least ${schema.minimum}`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} must be at most ${schema.maximum}`;
  }
  if (actual === "array") {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${path} has more than ${schema.maxItems} items`;
    for (const [index, item] of value.entries()) {
      const problem = schemaError(schema.items, item, `${path}[${index}]`);
      if (problem) return problem;
    }
  }
  if (actual === "object") {
    for (const key of schema.required ?? []) if (value[key] === undefined) return `${path ? path + "." : ""}${key} is required`;
    for (const [key, item] of Object.entries(value)) {
      const field = `${path ? path + "." : ""}${key}`;
      if (!schema.properties?.[key]) {
        if (schema.additionalProperties === false) return `${field} is not a known argument`;
        continue;
      }
      const problem = schemaError(schema.properties[key], item, field);
      if (problem) return problem;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Tool schemas.

const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const string = (description, extra = {}) => ({ type: "string", minLength: 1, maxLength: 200, description, ...extra });
const list = (items, description) => ({ type: "array", items, maxItems: 10_000, ...(description && { description }) });
const projectId = string("Project id from list_projects.");
const canvasId = string("Canvas id from list_projects or read_project.");
const nodeId = string("Node id from read_canvas.");
const revisionArg = string("The revision read_canvas, find_text or your last edit returned for this canvas; the edit applies to the canvas as it is now, refused only over what you have not read.");
// generation's keys with the types shared/image-meta.mjs checks, so a wrong one is named in English first.
const generationArg = (field) => ({
  string: () => ({ type: "string", maxLength: field.maxLength }),
  datetime: () => ({ type: "string", maxLength: 40, description: "ISO 8601 date and time, for example 2026-12-21T08:30:00Z." }),
  integer: () => ({ type: "integer" }),
  number: () => ({ type: "number", minimum: field.min, maximum: field.max }),
  "sha256[]": () => ({ type: "array", maxItems: field.maxItems, items: { type: "string", pattern: "^[0-9a-f]{64}$" }, description: "File ids of the pictures it was made from." }),
}[field.type]());
const fileArg = string("Image file id (64 hex characters) from list_image_candidates or read_canvas.", { pattern: "^[0-9a-f]{64}$", maxLength: 64 });
const shortFileArg = string("Image file id from list_image_candidates or read_canvas: all 64 hex characters, or its first 8 or more.", { pattern: "^[0-9a-f]{8,64}$", maxLength: 64 });
const ref = { type: "string", minLength: 1, maxLength: 200, description: "Your own name for the new element; later changes in this call may use it in place of an id." };
const elementRef = (what) => string(`${what}: an id from read_canvas, or a ref given earlier in this call.`);
// copy_nodes and move_nodes (FCV-065).
const revisionOf = (side) => string(`The revision read_canvas gave for the ${side} canvas.`);
const point = (description) => ({ ...object({ x: { type: "number", minimum: -1_000_000, maximum: 1_000_000 }, y: { type: "number", minimum: -1_000_000, maximum: 1_000_000 } }, ["x", "y"]), description });
const copyArgs = {
  project_id: string("Project id from list_projects; both canvases are in it."),
  from_canvas_id: string("The source canvas id."),
  to_canvas_id: string("The target canvas id."),
  to_revision: revisionOf("target"),
  ids: { type: "array", minItems: 1, maxItems: 500, items: string("A node or container id on the source canvas; a container brings all its nodes."), description: "What to copy or move." },
  offset: point("Move the copies by this much from their coordinates; not with at."),
  at: point("Put the copies' top-left here, keeping their arrangement; not with offset."),
};
const typeArg = { type: "string", maxLength: textLimits.type, description: "Free-form kind, such as 장면 or 인물; an empty string clears it." };
const props = {
  type: "array", maxItems: 200,
  description: "Key-value properties. The list replaces the element's old one; keys are trimmed and must be unique.",
  items: object({ key: { type: "string", maxLength: textLimits.propKey }, value: { type: "string", maxLength: 10_000 } }, ["key", "value"]),
};
const title = { type: "string", maxLength: textLimits.title };
// The owner sets the body's limit (FCV-115), so it is checked with the change; the schema only holds the most it can be.
const bodyNote = ` At most ${textLimits.body} characters unless the owner set another limit, which help names: split a longer text over several nodes.`;

const bodyEdits = {
  type: "array", maxItems: 200,
  description: "Replace parts of the body instead of sending it whole; not together with body. Applied in order: each old_text must occur exactly once in the body as the earlier edits left it, so include enough surrounding words, a particle too (석궁을 → 총을).",
  items: object({
    old_text: { type: "string", minLength: 1, maxLength: 500_000, description: "Text now in the body, exactly as read_canvas or find_text shows it." },
    new_text: { type: "string", maxLength: 500_000, description: "What replaces it; an empty string deletes it." },
  }, ["old_text", "new_text"]),
};

// Canvas pixels at 100% zoom, as read_canvas reports them; applied after every other change of the call (FCV-039).
const coordinate = (description) => ({ type: "number", minimum: -1_000_000, maximum: 1_000_000, description });
const position = {
  x: coordinate("Left edge in canvas pixels; x grows to the right. An element without a position needs x and y together."),
  y: coordinate("Top edge in canvas pixels; y grows downward."),
};
const size = (min, description) => ({ type: "number", minimum: min, maximum: 10_000, description });
const near = {
  ...object({
    of: elementRef("The node or container to stand beside"),
    side: { type: "string", enum: ["right", "below", "left", "above"], description: "Which side of it: right and left align top edges, below and above left edges." },
    gap: { type: "number", minimum: 0, maximum: 2_000, description: "Pixels kept from it and from everything else (default 80)." },
  }, ["of", "side"]),
  description: "Instead of x and y: place it beside another element, moving on that way past anything already there. Runs after every x and y of the call, and after the element it stands beside.",
};
const nodeGeometry = {
  ...position, near,
  width: size(24, "Card width in pixels (default 244)."),
  height: size(20, "Card height in pixels (default 165). It does not grow with the body: a longer body scrolls inside the card."),
  fit_height: { type: "boolean", description: "true instead of height: size the card to its whole text (at most 1000 px). The height is a guess, marked fit_pending, until the owner's open tab measures it; false drops a pending fit." },
};
const containerGeometry = {
  ...position, near,
  width: size(160, "Width in pixels of an empty container (default 268). One holding nodes sizes itself to them and refuses width."),
};
const nodeGeometryNote = " x, y and width are refused for a node that is in a container once the call's changes have run; height is its own.";

const changesSchema = object({
  add_nodes: list(object({ ref, title, type: typeArg, body: { type: "string", maxLength: textLimitRange.max, description: "Markdown." + bodyNote }, props, ...nodeGeometry }, ["title"]), "1. New nodes. Without x and y the app places them when the canvas is opened." + nodeGeometryNote),
  update_nodes: list(object({
    id: elementRef("Node"), title, type: typeArg,
    body: { type: "string", maxLength: textLimitRange.max, description: "The whole new body." + bodyNote }, edits: bodyEdits, props, ...nodeGeometry,
  }, ["id"]), "2. Changed fields of nodes; leave a field out to keep it." + nodeGeometryNote),
  add_containers: list(object({
    ref, title, type: typeArg, props, ...containerGeometry,
    children: list(elementRef("Node"), "Nodes to hold, stacked top to bottom unless given x and y. A node sits in one container at most; it moves here."),
  }, ["title"]), "3. New containers. Without x and y the app places them when the canvas is opened."),
  update_containers: list(object({ id: elementRef("Container"), title, type: typeArg, props, ...containerGeometry }, ["id"]), "4. Changed fields of containers; moving one moves its nodes."),
  place_nodes: list(object({
    node: elementRef("Node"), container: elementRef("Container"),
    index: { type: "integer", minimum: 0, description: "Its place in the container's list of nodes, from 0; the end when left out. The list orders nothing on the canvas." },
  }, ["node", "container"]), "5. Move nodes into a container (out of any other), each below its lowest node unless given x and y."),
  release_nodes: list(elementRef("Node"), "6. Take nodes out of their container."),
  add_edges: list(object({
    ref, from: elementRef("Node (never a container)"), to: elementRef("Node (never a container)"), title, type: typeArg, props,
    directed: { type: "boolean", description: "true (default): the story leads from one element to the other. false: a relation only." },
  }, ["from", "to"]), "7. New edges."),
  update_edges: list(object({ id: elementRef("Edge"), title, type: typeArg, props, directed: { type: "boolean" } }, ["id"]), "8. Changed fields of edges."),
  remove: list(elementRef("Node, container or edge"), "9. Elements to delete; a node's or container's edges go with it."),
  start: { type: ["string", "null"], maxLength: 200, description: "10. The node the story starts at (id or ref), or null for none." },
  ends: { ...object({ add: list(elementRef("Node")), remove: list(elementRef("Node")) }), description: "11. Nodes to mark or unmark as story endings." },
});

const guideFor = (bodyLimit) => `# FronyCanvas guide

FronyCanvas is the owner's story-planning canvas. Everything belongs to one person; there are no accounts.

## What it holds
- **Projects** hold a Markdown description and **canvases**. \`read_project\` gives the description with its \`revision\`; \`edit_project_description\` changes it, with \`edits\` like a node body's or as a whole \`description\` (refused with \`description_changed\` if it changed since that revision; \`edits\` that land on a changed description answer \`changed_since_read: true\` and your own revision, so read it before replacing it whole; and \`description_locked\` while the owner edits it in the app).
- A canvas holds **nodes** (a title, a Markdown body, an optional image), **containers** (a frame around nodes placed freely inside it; a node sits in at most one) and **edges** between nodes. An edge joins two nodes, never a container: to tie a group in, connect one of its nodes.
- Nodes, containers and edges each have an optional free-form \`type\` (장면, 인물, 복선, ...) and \`props\`, a list of \`{ key, value }\`.
- A canvas has a \`start\` node and \`ends\` nodes. A **directed** edge leads the story from one element to the next; an undirected edge (\`directed: false\`) is a relation, such as a friendship or a foreshadowing.
- Nodes and containers have a place and size on the canvas (see **Layout**); styling such as colours exists only in the app. An open tab reloads by itself after your edit.

## Tools
This guide is for FronyCanvas ${packageInfo.version}. If a tool named here is missing from your tool list, or its description disagrees with this guide, the client is holding an older list: carry on with the tools you have and tell the person to reconnect FronyCanvas (Claude Code: open the \`/mcp\` menu, choose FronyCanvas, then Reconnect; claude.ai and Claude Desktop: Settings → Connectors). This guide is always current.
- \`list_projects\`: every project and canvas with ids and counts. Start here; never ask the person for an id. A canvas marked \`legacy\` (an old drawing not yet opened in the app) or \`damaged\` has no counts and cannot be read here.
- \`read_project\`: a project's description, its \`revision\`, and canvases.
- \`edit_project_description\`: change a project's description, by edits or whole.
- \`read_canvas\`: a canvas's content, its \`revision\`, the reading-order \`outline\` and a per-node summary of image candidates. \`bodies\` limits which node bodies come back and \`sections\` which Markdown sections; \`known_revision\` answers only \`unchanged\` when nothing changed.
- \`find_text\`: where a word or phrase appears on a canvas, line by line, with the \`revision\`.
- \`create_project\`, \`create_canvas\`: a new project, a new empty canvas.
- \`rename_project\`, \`rename_canvas\`: a new name.
- \`edit_canvas\`: every content change to a canvas, in one call.
- \`copy_nodes\`, \`move_nodes\`: nodes and containers to another canvas of the project, with their bodies, images and the edges among them; the answer maps each old id to its new one.
- \`list_image_candidates\`, \`set_final_image\`, \`view_image\`: a node's image candidates.
- \`add_image_candidate\`: add a picture a generator made to a node's candidates.
- \`find_images\`: find a picture anywhere in a project by its name, prompt, model or the title of a node using it.
- \`rename_image\`: give an image a name, or clear it.
- \`list_canvas_versions\`, \`restore_canvas_version\`: the canvas's edit history.
- \`help\`: this guide.

## Revisions
\`read_canvas\` and \`find_text\` return a \`revision\`; \`edit_canvas\` and \`set_final_image\` need it. The owner may be editing the same canvas in the browser meanwhile, or another AI through these tools, so a write applies to the canvas as it is now, not as you read it:
- It goes ahead when nothing it changes was changed since your revision. The answer's \`changed_since_read\` (\`[{ id, parts }]\`) then lists what did change since, which you have not seen.
- A revision stands for what you have seen, not only for the canvas's state. The one a write returns counts what you wrote yourself as seen, but not what others changed meanwhile, so writing over that is still refused until you read it.
- It is refused with \`edit_conflict\` and \`conflicts: [{ id, parts }]\` when someone changed the same part of the same element and you have not read it since. An element removed since is the part \`exists\`.
- It is refused with \`not_read\` when it replaces a whole \`body\` your revision never showed you (left out by \`bodies\` or \`sections\`, or after \`find_text\`), or \`props\` after \`find_text\`. \`edits\`, writing an empty body and deleting the element need no such read.
- Both refusals save nothing and carry \`current\`, those parts as they are now, and a \`revision\` on which they count as read: redo the change on \`current\`, keep what is new in it, and call again with that revision. What is too long for \`current\` you read first, with \`bodies: [ids]\` and \`known_revision\`.
- Pass \`known_revision\` to every later \`read_canvas\` of a canvas, so that what you read before still counts as read.
- When a call's answer never reached you (a timeout, a dropped connection), it may have been saved all the same. Read the canvas before sending it again: a resent \`add_nodes\` makes a second node, and resent \`edits\` can apply twice.
- Parts are an element's own fields (\`title\`, \`body\`, \`type\`, \`props\`, \`image\`, an edge's \`from\`, \`to\`, \`directed\`), \`geometry\` (x, y, width, height), \`style\`, \`nodes\` (which nodes a container holds), \`container\` (which container holds a node), \`exists\`, \`start\` and \`end\`.
- A body changed through \`edits\` never conflicts on \`body\`: each \`old_text\` is looked up in the body as it is now.
- A revision read over an hour ago or before the server restarted, or one from the version history tools, cannot be compared: \`stale_revision\`, so read again.
- An element the owner is editing in the app right now (a card or a panel field in use) is locked: reads mark it \`locked_by: "owner"\`, and a write that would change it, remove it or move it is refused with \`node_locked\`, \`locked: [{ id, locked_by, retry_after }]\` and \`retry_after\` in seconds. Nothing of that call is saved: call again after that time with the same revision, or leave the element out. Adding new elements beside it, and edges to it, goes ahead.
Each successful write returns the new revision, so a follow-up edit can use it directly.

## edit_canvas
One call is one saved change, one version in the history and one reload of an open tab: put everything a request needs into a single call. Changes run in this fixed order: add_nodes, update_nodes, add_containers, update_containers, place_nodes, release_nodes, add_edges, update_edges, remove, start, ends. Give a new element a \`ref\` and use it in place of an id later in the same call; the answer maps each ref to its new id in \`created\`. If any change fails, nothing is saved and the error names the change, for example \`add_edges[2].to\`.

Titles, types and prop keys take at most ${textLimits.title} characters, a body at most ${bodyLimit} (the owner sets this one in the app; a body already longer may only shrink): split a longer text over several nodes (a container can hold them together).

To change a few words in a long body, send \`update_nodes: [{ id, edits: [{ old_text, new_text }] }]\` instead of the whole \`body\`. Edits apply in order, and each \`old_text\` must occur exactly once in the body as the earlier edits left it: \`text_not_found\` or \`text_ambiguous\` (with the count) otherwise, and nothing is saved. Include enough surrounding words, particles too, since 석궁을 becomes 총을 and 석궁과 becomes 총과; there is no replace-all, so a word kept in some places stays. The answer's \`edited\` lists each edit's text before and after with up to 40 characters of the line around it, enough to check the change without reading the canvas again.

## Layout
The owner arranges the canvas on purpose (the flow's direction, notes set aside), so read the layout before placing anything and keep to it.
- Coordinates are canvas pixels at 100% zoom: \`x\` grows to the right, \`y\` downward, and \`x\`, \`y\` are an element's top-left corner. Every frame is absolute, a contained node's too.
- \`read_canvas\` gives each node and container \`x\`, \`y\`, \`width\` and \`height\`, with \`bodies: []\` too. \`x\` and \`y\` are \`null\` for an element without a stored position: the app puts it right of everything when the canvas is opened, and stores that place only with the owner's next save in the app.
- A node card is 244 × 165 by default. Its height is stored: a longer body scrolls inside the card. To show a node's whole text, give \`fit_height: true\` instead of \`height\` (with \`add_nodes\` or \`update_nodes\`, after a body change too). The height is then a guess from the text, marked \`fit_pending: true\` in \`frames\` and \`read_canvas\`, until a tab with the canvas open measures the rendered text, at once if the owner has it open, else when they next open it; it stays at most 1000 px. The measured height is saved as a change by the app: nodes below it in its container move down with it, but free elements below it do not, so place them with \`near\` after the fit has landed or leave room. Moving or resizing that node on a revision from before the measurement gives \`edit_conflict\` with its place and size now.
- A container wraps its nodes: its frame is their bounding box with 12 px around and its header above (56 px, and 20 more per prop row up to 4), so it grows and shrinks as they move. Its nodes take \`x\`, \`y\`, \`width\` and \`height\` like free nodes. Moving a container moves its nodes; one holding nodes takes no \`width\`. A node put in a container without \`x\`, \`y\` goes below its lowest node.
- To put an element beside another, give \`near: { of, side, gap }\` instead of \`x\`, \`y\`: \`side\` is \`right\`, \`below\`, \`left\` or \`above\` (right and left align top edges, below and above left edges) and \`gap\` defaults to 80. If anything already stands closer than \`gap\` to that place, even something added since you read, the element moves on the same way past it, so it never lands on another; free elements are checked against free nodes and containers, a node in a container against that container's nodes. \`near\` runs after every \`x\`, \`y\` of the call, and each element after the one it stands beside, so a chain works in any order: n1 \`near\` an existing node, n2 \`near\` n1, a node \`near\` a new container placed with \`near\`. Its \`of\` needs a position; \`frames\` in the answer says where each one landed.
- \`add_nodes\`, \`update_nodes\`, \`add_containers\` and \`update_containers\` take \`x\`, \`y\`, \`width\` (and \`height\` for nodes). They apply after every other change of the call, so one call can add, release or group an element and place it. Leave \`x\`, \`y\` out to let the app place a new element. Keep about 80 px between elements.
- The \`edit_canvas\` answer lists in \`frames\` (at most 100) the \`id\`, \`x\`, \`y\`, \`width\` and \`height\` of every node and container the call created, moved or resized, containers that grew around their nodes and nodes pushed down included, so you need no read to check where things landed.
- The \`edit_canvas\` answer lists in \`overlaps\` (at most 50) each pair of free nodes or containers, or of nodes in one container, that overlap after the call but did not before; move one of them unless the owner wants them stacked.
- \`read_canvas\` gives \`view\`, the area of the canvas the owner's open tab shows right now (\`x\`, \`y\`, \`width\`, \`height\` in the same pixels), or \`null\` when no tab has it open and visible. When the owner is watching, put new elements inside \`view\` (or \`near\` something in it) so they see them arrive; it changes whenever they pan or zoom, so read it in the same turn.
- Moving free elements also reorders the unconnected part of \`outline\`, which follows x then y.
- A drag in the app changes only the \`geometry\` of what was dragged, so it stops your edit only when you place the same element (see **Revisions**).

## Reading only what you need
A long canvas need not be read whole. \`find_text\` shows where a phrase appears (titles, bodies, props), one entry per line with up to 40 characters around it, cut without a marker so any piece of it can be an \`old_text\`, plus the \`revision\`: enough to write \`edits\` and call \`edit_canvas\` directly, but not to replace a whole body. \`read_canvas\` with \`bodies: [ids]\` returns those node bodies only and \`body_length\` for the rest; \`bodies: []\` gives the structure alone. Pass \`known_revision\` to get just \`{ revision, unchanged: true, view }\` when nothing changed since; with \`bodies\` or \`sections\` as well, that answer carries the asked texts as \`nodes\`, without the structure again.

Bodies often share Markdown headings (\`## Notes\` in every scene). \`read_canvas\` with \`sections: ["Notes"]\` gives each node (or each node in \`bodies\`) only that section, from its heading to the next heading of the same or a higher level, as \`sections: [{ heading, line, text }]\` beside \`body_length\`; a node without it shows \`body_length\` alone. Headings match by their text, case and \`#\` level ignored, and \`#\` lines inside fenced code are not headings. Any read that leaves body text out lists \`headings\`, each heading on the canvas with how many nodes carry it, and \`unmatched\` names an asked heading no node has. A section is the body's own text, so any piece of it can be an \`old_text\`; but a node read by sections holds more than you saw, so change it with \`edits\`, never a whole \`body\`. \`find_text\` names the \`section\` each body line sits under.

## @ references
A node can be named by a \`ref\` prop (one name of letters, digits and \`_\`, such as \`ref: harbour_night\`), and a body names it as \`@harbour_night\` at the start of a line or after a space, outside code. The name runs while letters, digits or \`_\` follow, so \`@harbour_night]\` and \`@harbour_night:\` name it but \`@harbour_nights\` does not; it links only to a ref written exactly so. \`@keeper [smile]\` names the node with \`ref: keeper_smile\` when there is one, else \`keeper\`. The app shows each mention with the named node's picture and lists where a node is named. \`read_canvas\` gives \`ref_problems\` when there are any: \`broken\` mentions naming no node, \`duplicates\` (one ref on several nodes; copies keep props, so give a copy its own ref) and \`invalid\` refs that are not one name. To find where a ref is used, \`find_text\` it with its \`@\`.

## Image candidates
FronyCanvas makes no pictures: outside generators add them to a node with \`add_image_candidate\`, as base64 \`data\` (or a \`file\` already in the project) with what made it in \`generation\` and a \`name\`. The node must exist, so create it first with \`edit_canvas\`. A picture file is far too long to write out as an argument: one on disk is sent by a script that posts this tool call to the MCP endpoint itself, with its own key. A new candidate shows on the card only once \`set_final_image\` makes it the final image.
- **Retrieval** candidates (the app calls them 시안, Drafts) are coded Draft-01, Draft-02, ..., in any number.
- Any Retrieval image may get any number of **Refine** images (the app's 다듬기), coded after it with a letter: Draft-04a, Draft-04b, ... There is no shortlist: to know which draft to refine, ask the owner. Use the app's names when talking to the owner; the tools and fields keep retrieval and refine.
- An image keeps its code for good: numbers and letters follow the order images were added and are never reused, so a removal leaves a gap (Draft-01, Draft-03) rather than renaming the rest.
- The **final** image is the node's \`image\`, chosen with \`set_final_image\` from any of the node's candidates, Retrieval or Refine.
- \`view_image\` shows a 480 px thumbnail. It takes a file id whole or by its first 8 or more characters; \`file_ambiguous\` means more than one file starts so.
- An image may have a **name** (\`name\`), usually the file name it was uploaded with. It belongs to the image file, so it is the same on every node that uses it; \`rename_image\` changes or clears it. Without one the app shows the node's code (Draft-03).
- To give the owner a picture to save or post, hand them its \`download_url\` (from \`find_images\`, \`list_image_candidates\` or the \`view_image\` caption): it saves the stored WebP under the image's name and opens only on the owner's own network (with Tailscale on, for a home server), so never fetch it yourself. Where no link comes back, they save it with Download (다운로드) in the node's Image work (이미지 작업).

## History
Earlier versions of a canvas are kept on this machine: on the first write, after 10 minutes, whenever the writer changes (browser, api, mcp) and before a restore. \`restore_canvas_version\` keeps the current state as a version first, so a restore can be undone.

## Errors
A failed call answers \`{ code, message, retryable, next_tool }\`. Call \`next_tool\`; when \`retryable\` is true, the same call may succeed after that (or at once for \`internal\`). Not available here: uploading images, deleting projects or canvases (the owner moves them to the trash in the app).
`;

const tools = [
  {
    name: "help",
    description: "Explains this service itself: what it keeps, how its tools fit together, revisions, errors and what it cannot do. Use it before the first call of a conversation or when unsure which tool fits. Main tools: list_projects, read_canvas, edit_canvas, list_image_candidates, view_image.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_projects",
    description: "Use when the person asks what stories, projects or canvases they have, or mentions one by name (\"my fantasy story\", \"the act 2 board\"). Lists every project with its canvases and each canvas's node, container and edge counts. Call it first to get project_id and canvas_id for the other tools; never ask the person for an id. Projects and canvases in the trash are left out.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_project",
    description: "Use when the person asks what a project is about, wants its notes or description, or asks which canvases it has. Needs project_id from list_projects. Returns the project's name, its Markdown description (cut at 20,000 characters with truncated: true) with its revision for edit_project_description, and its canvases with counts. For a canvas's content use read_canvas.",
    inputSchema: object({ project_id: projectId }, ["project_id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_canvas",
    description: "Use when the person asks what is on a canvas, wants a plot or branch summarised, asks about a scene or character, or before changing a canvas. Needs project_id and canvas_id from list_projects. Returns the revision (pass it to edit_canvas or set_final_image), start and ends, nodes with their Markdown bodies, containers with their children, edges, the outline in reading order, view (the area the owner's open tab shows, or null) and, per node with image candidates, how many there are and the final one. Read only what you need: bodies picks the nodes whose body comes back (the rest show body_length, [] gives the structure alone); sections gives only the Markdown sections under the named headings (a node read so holds more: change it with edits, never a whole body); known_revision answers only { revision, unchanged: true, view } when nothing changed since, plus the asked bodies or sections. To find a word or name across the canvas use find_text instead. Each node and container also has x, y, width and height in canvas pixels (x and y null until placed); help explains the layout. An element the owner is editing in the app now carries locked_by. ref_problems lists @ref mentions naming no node and refs on several nodes. Styling is left out.",
    inputSchema: object({
      project_id: projectId, canvas_id: canvasId,
      bodies: list(nodeId, "Node ids whose Markdown body to include; the other nodes show body_length. Leave out for every body, [] for none."),
      sections: {
        type: "array", minItems: 1, maxItems: 50, items: { type: "string", minLength: 1, maxLength: 200 },
        description: "Markdown heading names (\"Notes\" or \"## Notes\"; case and # level ignored): each node, or each node in bodies, gives only those sections, as sections: [{ heading, line, text }] beside body_length, never its whole body.",
      },
      known_revision: string("A revision you already read; if the canvas still has it, the answer is only { revision, unchanged: true, view }.", { pattern: "^[0-9a-f]{64}$", maxLength: 64 }),
    }, ["project_id", "canvas_id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "find_text",
    description: "Use when the person asks where a word, name or phrase appears on a canvas (\"where do we mention the crossbow\", \"which scenes call her 서큐버스\"), wants a term or setting made consistent, or before changing a word across scenes. Needs project_id and canvas_id from list_projects. Finds the exact text, letter case ignored, in node titles, bodies and props and in container and edge titles and props. Returns the revision, total occurrences and one match per line that holds the text: kind, id, title, field (title, body or props.<key>), line number, count and up to 40 characters of the line on each side, cut without any marker, so every piece of it is exact body text. That is enough to write update_nodes edits and call edit_canvas with this revision, without read_canvas; replacing a whole body needs that body read first. At most 200 lines; truncated: true beyond.",
    inputSchema: object({
      project_id: projectId, canvas_id: canvasId,
      query: { type: "string", minLength: 1, maxLength: 1000, description: "The text to find, as it is written; not a pattern." },
    }, ["project_id", "canvas_id", "query"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "edit_project_description",
    description: "Use when the person asks to write, add to or change a project's description, overview or notes (its Markdown text, not a canvas): genre, play time, platforms, goals, references. Needs project_id from list_projects and the revision from read_project. To change a few words send edits ([{ old_text, new_text }]): each old_text must occur exactly once in the description as the earlier edits left it (text_not_found or text_ambiguous otherwise, and nothing is saved); they apply to the description as it is now, and changed_since_read: true says it had changed. description replaces the whole text: it is refused with description_changed if the description changed since your revision, and while read_project shows only part of a longer description. Refused with description_locked while the owner is editing the description in the app. Returns the new revision and, for edits, edited: each change with the words around it, so no read is needed to check it. For a canvas use edit_canvas.",
    inputSchema: object({
      project_id: projectId,
      revision: string("The revision read_project or your last edit_project_description returned.", { pattern: "^[0-9a-f]{64}$", maxLength: 64 }),
      description: { type: "string", maxLength: descriptionLimit, description: "The whole new description in Markdown, at most 20,000 characters; not together with edits." },
      edits: {
        ...bodyEdits,
        description: "Replace parts of the description instead of sending it whole; not together with description. Applied in order: each old_text must occur exactly once as the earlier edits left it.",
        items: object({
          old_text: { ...bodyEdits.items.properties.old_text, description: "Text now in the description, exactly as read_project shows it." },
          new_text: bodyEdits.items.properties.new_text,
        }, ["old_text", "new_text"]),
      },
    }, ["project_id", "revision"]),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "copy_nodes",
    description: "Use when the person asks to copy or duplicate scenes, a storyline, a branch or a container from one canvas to another canvas of the same project (for example to start a new draft canvas from the old one). Needs the canvas ids from list_projects, the element ids from read_canvas of the source, and to_revision from read_canvas of the target. Copies each node's title, body, type, props, image and image candidates, each container with all its nodes, and every edge between the copied elements, under new ids; a node whose container is not copied comes out free where it was drawn. Edges to elements not copied are not copied and come back in edges_left_behind. The copies keep their coordinates unless offset or at moves them. One call writes the target once. Returns ids (each source id to its copy's id, ready for edit_canvas), to_revision, frames and overlaps with what was on the target. To take them out of the source too use move_nodes; within one canvas use edit_canvas.",
    inputSchema: object({ ...copyArgs }, ["project_id", "from_canvas_id", "to_canvas_id", "to_revision", "ids"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "move_nodes",
    description: "Use when the person asks to move scenes, a storyline, a branch or a container from one canvas to another canvas of the same project. Needs the canvas ids from list_projects, the element ids and from_revision from read_canvas of the source, and to_revision from read_canvas of the target. Works as copy_nodes (same ids, offset, at and answer) and then removes the moved elements from the source, with every edge that touched them; edges to elements left behind come back in edges_left_behind. Nothing changes if either side is refused: stale_revision, edit_conflict when a moved element changed in the source since from_revision, or node_locked while the owner edits one of them. Returns ids, to_revision, from_revision, frames and overlaps. Within one canvas use edit_canvas.",
    inputSchema: object({ ...copyArgs, from_revision: revisionOf("source") }, ["project_id", "from_canvas_id", "from_revision", "to_canvas_id", "to_revision", "ids"]),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "create_project",
    description: "Use when the person asks for a new project (a new story, game or book to plan). Returns project_id, ready for create_canvas and edit_project_description. Check list_projects first so you do not make a second project with the same name. Projects cannot be deleted here; the owner moves them to the trash in the app.",
    inputSchema: object({ name: { type: "string", minLength: 1, maxLength: 120, description: "The project name, 1–120 characters." } }, ["name"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "rename_project",
    description: "Use when the person asks to rename (retitle) a project. Needs project_id from list_projects. Returns the project's id and new name. For a canvas use rename_canvas.",
    inputSchema: object({ project_id: projectId, name: { type: "string", minLength: 1, maxLength: 120, description: "The new name, 1–120 characters." } }, ["project_id", "name"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "rename_canvas",
    description: "Use when the person asks to rename (retitle) a canvas, board or chapter. Needs project_id and canvas_id from list_projects. Returns the canvas's id and new name. For a project use rename_project.",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId, name: { type: "string", minLength: 1, maxLength: 120, description: "The new name, 1–120 characters." } }, ["project_id", "canvas_id", "name"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "create_canvas",
    description: "Use when the person wants a new, empty canvas (board, chapter, page) in a project. Needs project_id from list_projects. Returns canvas_id and revision, ready for edit_canvas. Not for copying or renaming a canvas.",
    inputSchema: object({ project_id: projectId, name: { type: "string", minLength: 1, maxLength: 120, description: "The canvas name, 1–120 characters." } }, ["project_id", "name"]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "edit_canvas",
    description: "Use when the person asks to add, write, change, connect, group, reorder or delete scenes, notes, containers or connections on a canvas, or to set where the story starts or ends. Pass the revision from read_canvas or find_text. To change a few words in a long body send update_nodes edits ([{ old_text, new_text }]), not the whole body: each old_text must occur exactly once (text_not_found or text_ambiguous otherwise, and nothing is saved), and the answer's edited shows each change in its line, so no read is needed to check it. One call is one saved change, so put every change into a single call. Changes run in this order: add_nodes, update_nodes, add_containers, update_containers, place_nodes, release_nodes, add_edges, update_edges, remove, start, ends. Give a new element a ref (any string) and use that ref in place of an id later in the same call. Titles, types and prop keys take at most 50 characters, a body what help says: split longer text over several nodes. Nodes, in a container too, take x, y, width and height (or fit_height: true), and containers x, y (width only while empty), in the pixels read_canvas shows, or near: { of, side } to stand beside another element; positions apply after every other change, and without x and y the app places a new element. If any change fails nothing is saved and the error names it (for example add_edges[2].to). The edit applies to the canvas as it is now. edit_conflict (someone changed the same part and you have not read it) and not_read (a whole body you have not read) save nothing and show those parts in current: redo the change on them with the answer's revision. If an answer never arrives, read before resending. An element the owner is editing in the app is refused with node_locked and retry_after: call again later, or leave it out. Returns the new revision, created (each ref to its new id), edited, frames (where created, moved or resized elements now are), overlaps (pairs of elements that newly overlap) and changed_since_read (what others changed meanwhile).",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId, revision: revisionArg, changes: changesSchema }, ["project_id", "canvas_id", "revision", "changes"]),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "list_image_candidates",
    description: "Use when the person asks about the pictures or image options for a scene: which candidates exist, which is shown, or how one was generated. Needs project_id and canvas_id from list_projects and node_id from read_canvas. Returns the node's Retrieval candidates (Draft-01, Draft-02, ...) and Refine images (Draft-01a, ...), each with file, name, addedAt, width, height, its generation details (model, prompt, seed, ...), extra and download_url, plus the node's final image. To look at one, use view_image; to give the person a picture to save, give them its download_url.",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId, node_id: nodeId }, ["project_id", "canvas_id", "node_id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_image_candidate",
    description: "Use when an image generator or a script has made a picture for a scene and it should become one of the node's image candidates (\"add this render to the cabin scene\"), as a Draft or as a Refine of one. Needs project_id and canvas_id from list_projects and node_id from read_canvas; create the node first with edit_canvas if it is new. Send the image file as base64 in data with mime_type, or a picture already in the project by file (from find_images). A file is far too long to type out: a picture on disk is sent by a script that posts this tool call to the MCP endpoint itself. The same picture twice on one node is refused. Returns the file id and its code (Draft-05, or Draft-05a under refine_of). It does not show the picture on the card: call set_final_image with that file for that.",
    inputSchema: object({
      project_id: projectId, canvas_id: canvasId, node_id: nodeId,
      data: { type: "string", minLength: 1, maxLength: Math.ceil(maxUploadBytes / 3) * 4, description: "The image file's bytes in base64 on one line, without line breaks or a data: prefix; PNG, JPEG, WebP or GIF of at most 32 MiB. Give data or file." },
      mime_type: { type: "string", enum: ["image/png", "image/jpeg", "image/webp", "image/gif"], description: "The format of data; required with it." },
      file: string("A picture already in this project (64 hex characters, from find_images or list_image_candidates) to add instead of data.", { pattern: "^[0-9a-f]{64}$", maxLength: 64 }),
      name: string(`The picture's name, one line of at most ${imageNameLimit} characters, often its file name; only with data.`, { minLength: 0, maxLength: imageNameLimit, pattern: "^[^\\u0000-\\u001f\\u007f]*$" }),
      generation: { ...object(Object.fromEntries(generationFields.map((field) => [field.key, generationArg(field)]))), description: "What made the picture, every key optional; only with data. Anything else goes in extra." },
      extra: { type: "object", description: "Anything else to keep with the picture, only with data: at most 50 keys, each a string of up to 2000 characters, a number or true/false." },
      refine_of: string("To add a Refine image instead of a Retrieval one: the file id of the node's Retrieval image it refines.", { pattern: "^[0-9a-f]{64}$", maxLength: 64 }),
    }, ["project_id", "canvas_id", "node_id"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  {
    name: "set_final_image",
    description: "Use when the person chooses which image a scene shows (\"use Draft-04b for this scene\"). Needs node_id and revision from read_canvas and a file from list_image_candidates; the file must be one of that node's candidates. Saves it as the node's image in one canvas change and returns the new revision. On edit_conflict or stale_revision call read_canvas again.",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId, node_id: nodeId, file: fileArg, revision: revisionArg }, ["project_id", "canvas_id", "node_id", "file", "revision"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "view_image",
    description: "Use when the person wants to see a picture, or when you need to look at an image before describing or choosing it. Needs project_id and a file id from read_canvas or list_image_candidates (all 64 characters, or its first 8 or more when only one file starts so). Returns a 480 px thumbnail and a one-line caption with the candidate code when known and the link the person saves the picture from; never the full-size file. Images cannot be uploaded here.",
    inputSchema: object({ project_id: projectId, file: shortFileArg }, ["project_id", "file"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "find_images",
    description: "Use when the person asks for a picture by what it shows or what it is called (\"find the lighthouse at dawn picture\", \"the image from the harbour prompt\"), anywhere in a project, to show, rename or save it. Needs project_id from list_projects. Searches every image of the project by its name, its generation prompt and model, and the titles of the nodes that use it; every word must match, case ignored. Returns up to 20 images, those whose name holds every word first, each with file, name, matched_in, the start of its prompt, used_in (canvas, node, code and whether it is the node's final image; empty when no node uses it any more) and download_url. To look at one use view_image; to give the person a picture to save, give them its download_url. For one node's images use list_image_candidates.",
    inputSchema: object({ project_id: projectId, query: string("Words the picture's name, prompt, model or node title holds, for example \"lighthouse dawn\".") }, ["project_id", "query"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "rename_image",
    description: "Use when the person asks to name or rename a picture (\"call Draft-03 harbour at dawn\"), or to clear its name. Needs project_id and a file id from list_image_candidates or read_canvas (all 64 characters, or its first 8 or more when only one file starts so). The name belongs to the image file, so every node that uses it shows the new name; an empty name clears it and the app shows the node's Draft code instead. Returns the file and its name.",
    inputSchema: object({
      project_id: projectId, file: shortFileArg,
      name: string("The new name, one line of at most 100 characters; an empty string clears it.", { minLength: 0, maxLength: 100 }),
    }, ["project_id", "file", "name"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "list_canvas_versions",
    description: "Use when the person wants to undo, go back, see what changed or recover an earlier state of a canvas. Needs project_id and canvas_id from list_projects. Lists the kept earlier versions, newest first, with when they were saved, who wrote them (browser, api, mcp) and their node count. Restore one with restore_canvas_version.",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId }, ["project_id", "canvas_id"]),
    annotations: { readOnlyHint: true },
  },
  {
    name: "restore_canvas_version",
    description: "Use when the person wants a canvas put back the way it was at an earlier version. Needs version_id from list_canvas_versions. Saves that version as the current canvas; the state before the restore is kept as a version, so the restore can be undone. Returns the new revision.",
    inputSchema: object({ project_id: projectId, canvas_id: canvasId, version_id: string("Version id from list_canvas_versions.") }, ["project_id", "canvas_id", "version_id"]),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];
export const toolList = tools;

// ---------------------------------------------------------------------------------------------------
// Tool handlers over the backend's store.

const toRevision = (etag) => etag.slice(1, -1);
const bare = (value) => value.replace(/^"|"$/g, "");

function handlers(store) {
  const projectPath = (projectId) => store.folder(store.projects, projectId);

  // Counts per canvas; a canvas that is still only an Excalidraw drawing has none.
  async function canvasRows(projectId, canvases) {
    const parent = join(projectPath(projectId), "canvases");
    const rows = [];
    for (const canvas of canvases) {
      const textOf = await store.boardDocument(join(parent, canvas.id));
      let tally;
      try {
        tally = counts(store.storedBoard(textOf));
      } catch (error) {
        if (error.code === "legacy_canvas") tally = { legacy: true };
        else if (error.status === 400) tally = { damaged: true };
        else throw error;
      }
      rows.push({ id: canvas.id, name: canvas.name, ...tally });
    }
    return rows;
  }

  const projectView = (projectId) => store.withProjectLock(projectId, async () => {
    const detail = await store.projectDetail(projectId);
    return { detail, canvases: await canvasRows(projectId, detail.canvases) };
  });

  async function readBoard(projectId, canvasId) {
    return store.withProjectLock(projectId, async () => {
      const { path, canvas } = await store.canvasMetadata(projectId, canvasId);
      const document = await store.boardDocument(path);
      let board;
      try {
        board = store.storedBoard(document);
      } catch (error) {
        if (error.status === 400 && !error.code) failWith("invalid_board");
        throw error;
      }
      return { path, canvas, board, stored: toRevision(store.revision(document)) };
    });
  }

  // What the holder of `revision` has seen, against the board as it is now: `changed` are the units someone else
  // changed since, `unread` those it was never shown, `news` the changed ones an answer has not named yet.
  function compare(canvas, revision, stored, board) {
    const before = boardUnits(board);
    const now = fingerprint(before);
    const known = recall(canvas, revision) ?? (revision === stored ? { board: now, seen: now } : null);
    if (!known) failWith("stale_revision");
    const seen = seenOf(known, now);
    const apart = changedUnits(seen, now);
    const changed = new Set(apart.filter((key) => seen.get(key) !== unseen));
    return {
      board, stored, before, now, seen, apart, changed, unread: new Set(apart.filter((key) => !changed.has(key))),
      news: [...changed].filter((key) => known.board.get(key) !== now.get(key)),
    };
  }

  // One MCP write, applied to the board as it is now (FCV-041). `apply(board)` answers { board, anchored?, unread? }.
  // When the canvas moved on since `revision`, the write still goes ahead unless it changes a unit (an element
  // and field group, shared/board-merge.js) that its caller has not seen as it is now; a body changed only through
  // `edits` (`anchored`) finds its place by content and never counts, and deleting an element needs no reading of
  // it. A revision no longer kept is stale. The revision it answers has seen what the caller had and what it wrote,
  // not what others changed meanwhile (FCV-112), nor the `unread` units `apply` names.
  async function writeOnLatest(projectId, canvasId, revision, apply) {
    const canvas = `${projectId}/${canvasId}`;
    revision = bare(revision);
    let outcome;
    const saved = await store.writeBoard(projectId, canvasId, (board, { etag }) => {
      const view = compare(canvas, revision, toRevision(etag), board);
      let result;
      try {
        result = apply(board);
      } catch (error) {
        const removed = error.missing && ["node", "container", "edge"].some((kind) => view.changed.has(`${kind}:${error.missing}`));
        if (removed) refuseUnseen(canvas, view, [...view.changed].filter((key) => key === `node:${error.missing}` || key === `container:${error.missing}` || key === `edge:${error.missing}`));
        throw error;
      }
      const after = boardUnits(result.board);
      const own = changedUnits(view.before, after);
      refuseLocked(canvas, own);
      const inPlace = (key) => describeUnit(key).part === "body" && result.anchored?.has(unitElement(key));
      const changed = own.filter((key) => view.changed.has(key) && !inPlace(key));
      const unread = own.filter((key) => view.unread.has(key) && after.has(key) && !inPlace(key));
      if (changed.length || unread.length) refuseUnseen(canvas, view, changed, unread);
      const written = fingerprint(after);
      const seen = new Map(written);
      const wrote = new Set(own.filter((key) => !inPlace(key)));
      for (const key of view.apart) {
        if (wrote.has(key)) continue;
        if (view.seen.has(key)) seen.set(key, view.seen.get(key));
        else seen.delete(key);
      }
      for (const key of result.unread ?? []) if (seen.has(key)) seen.set(key, unseen);
      outcome = { result, written, seen, view };
      return result.board;
    }, { source: "mcp" });
    const { result, view } = outcome;
    if (view.changed.size) {
      log("mcp", "rebased", { project: projectId, canvas: canvasId, base: shortRevision(revision), since: view.changed.size, anchored: result.anchored?.size ?? 0 });
    }
    const changedSince = byElement(view.news);
    return {
      revision: handOut(canvas, toRevision(saved.etag), outcome.written, outcome.seen), result,
      ...(changedSince.length && { changed_since_read: changedSince }),
    };
  }

  // Whether a move may take `ids` out of the source canvas now (FCV-065): the revision is one this server
  // handed out, none of them changed since, and the owner is editing none of them. Writes nothing, so a move
  // refused here leaves both canvases as they were. Answers what the caller has not read of them.
  function checkRemovable(projectId, canvasId, revision, board, stored, ids) {
    const canvas = `${projectId}/${canvasId}`;
    const view = compare(canvas, bare(revision), stored, board);
    const touched = changedUnits(view.before, boardUnits(removeElements(board, ids)));
    refuseLocked(canvas, touched);
    const changed = touched.filter((key) => view.changed.has(key));
    if (changed.length) refuseUnseen(canvas, view, changed);
    return touched.filter((key) => view.unread.has(key));
  }

  // copy_nodes and move_nodes (FCV-065): the target gets the copies in one write, their image candidates
  // follow, and a move then takes the originals out of the source. Should that last write still be refused,
  // the target takes its copies back, so the call changes neither canvas.
  async function copyNodes({ project_id, from_canvas_id, from_revision, to_canvas_id, to_revision, ids, offset, at }, move) {
    if (from_canvas_id === to_canvas_id) failWith("invalid_arguments", "The source and target are the same canvas; edit_canvas moves elements within a canvas.");
    if (offset && at) failWith("invalid_arguments", "Give offset or at, not both.");
    const { path: fromPath, board: source, stored } = await readBoard(project_id, from_canvas_id);
    const preview = copyElements(source, ids, validateBoard(emptyBoard()));
    const unread = move ? checkRemovable(project_id, from_canvas_id, from_revision, source, stored, preview.removable) : [];
    // The image candidates are read before anything is written, so a damaged set refuses the call whole.
    const sets = new Map();
    for (const id of preview.removable) {
      if (!isNodeId(id) || !source.nodes.some((node) => node.id === id)) continue;
      const set = await readSet(fromPath, id);
      if (set.retrieval.length) sets.set(id, set);
    }
    const { path: toPath } = await store.withProjectLock(project_id, () => store.canvasMetadata(project_id, to_canvas_id));
    const written = await writeOnLatest(project_id, to_canvas_id, to_revision, (board) => {
      const copied = copyElements(source, ids, board, { offset, at });
      // A body the caller has not read stays unread on the canvas it moves to (FCV-112).
      return { ...copied, unread: unread.map((key) => key.split(":")).map(([kind, id, field]) => `${kind}:${copied.ids[id]}:${field}`) };
    });
    const copied = written.result;
    let moved = null;
    try {
      for (const [id, set] of sets) await updateSet(toPath, copied.ids[id], () => ({ ...set, node: copied.ids[id] }));
      if (move) moved = await writeOnLatest(project_id, from_canvas_id, from_revision, (board) => ({ board: removeElements(board, copied.removable) }));
    } catch (error) {
      await writeOnLatest(project_id, to_canvas_id, written.revision, (board) => ({ board: removeElements(board, Object.values(copied.ids)) }))
        .catch((undo) => log("mcp", "move_undo_failed", errorFields(undo), "error"));
      throw error;
    }
    return text({
      ids: copied.ids, to_revision: written.revision, ...(moved && { from_revision: moved.revision }),
      ...(copied.left.length && { edges_left_behind: copied.left }),
      ...(copied.frames.length && { frames: copied.frames }), ...(copied.overlaps.length && { overlaps: copied.overlaps }),
    });
  }

  // `code` names an image without a name in its download (FCV-100).
  async function imageInfo(projectId, file, code) {
    const info = await fileMeta(projectPath(projectId), file);
    const link = downloadUrl(store, projectId, file, info?.original.name ? "" : code);
    return {
      name: info?.original.name ?? null, width: info?.stored.width ?? null, height: info?.stored.height ?? null,
      generation: info?.generation ?? {}, extra: info?.extra ?? {}, ...(link && { download_url: link }),
    };
  }

  return {
    // Local mode tells the AI where the owner opens the canvases, which it cannot know otherwise (FCV-092).
    help: () => ({ content: [{ type: "text", text: store.appUrl ? `${guideFor(store.settings().textLimits.body)}\n\nThe owner opens these canvases in the browser at ${store.appUrl()}: give that address when they ask where to see a canvas.` : guideFor(store.settings().textLimits.body) }] }),

    async list_projects() {
      const projects = (await store.listFolders(store.projects, "project.json")).filter((item) => !store.isArchived(item));
      const answer = [];
      for (const project of projects) {
        const { canvases } = await projectView(project.id);
        answer.push({ id: project.id, name: project.name, canvases });
      }
      return text(answer);
    },

    async read_project({ project_id }) {
      const { detail, canvases } = await projectView(project_id);
      const truncated = detail.description.length > descriptionLimit;
      return text({
        id: detail.id, name: detail.name, description: detail.description.slice(0, descriptionLimit),
        ...(truncated && { truncated: true }), revision: detail.descriptionRevision, canvases,
      });
    },

    // FCV-067: whole text only over the revision the AI read, edits on the text as it is now, never while the
    // owner edits it in the app.
    async edit_project_description({ project_id, revision, description, edits }) {
      if ((description === undefined) === (edits === undefined)) {
        failWith("invalid_arguments", "Give either description (the whole new text) or edits, not both and not neither.");
      }
      const locked = lockedElements(`${project_id}/description`).get("description");
      if (locked) {
        log("mcp", "refused_locked", { elements: ["description"], retry_after: Math.min(5, locked) }, "warn");
        failWith("description_locked", `The owner is editing this project's description in the app right now, so nothing was saved. Call again in about ${Math.min(5, locked)} seconds.`, { retry_after: Math.min(5, locked) });
      }
      let edited = [];
      // Edits land on a text that changed since the revision, but do not show it: the answer keeps the caller's
      // revision, so replacing the whole text is still refused until it is read again (FCV-112).
      let changed = false;
      const written = await store.writeDescription(project_id, (current) => {
        if (description !== undefined) {
          if (current.length > descriptionLimit) failWith("invalid_arguments", "This description is longer than read_project shows (truncated: true), so it cannot be replaced whole; change it with edits.");
          if (revision !== store.descriptionRevision(current)) failWith("description_changed");
          return description;
        }
        changed = revision !== store.descriptionRevision(current);
        try {
          ({ text: current, edited } = editDescription(current, edits));
        } catch (error) {
          if (error.code === "text_not_found" || error.code === "text_ambiguous") error.details = { next_tool: "read_project" };
          throw error;
        }
        if (current.length > 500_000) failWith("invalid_arguments", "The description would be longer than 500,000 characters.");
        return current;
      });
      return text({ revision: changed ? revision : written.revision, ...(changed && { changed_since_read: true }), ...(edited.length && { edited }) });
    },

    async read_canvas({ project_id, canvas_id, bodies, sections, known_revision }) {
      const { path, canvas, board, stored } = await readBoard(project_id, canvas_id);
      const key = `${project_id}/${canvas_id}`;
      const view = ownerView(key);
      bodies?.forEach((id, index) => {
        if (!board.nodes.some((node) => node.id === id)) failWith("unknown_node", `bodies[${index}]: no node "${id}" on this canvas; read_canvas with bodies: [] lists every node id.`);
      });
      const partial = bodies !== undefined || sections !== undefined;
      // An asked heading no node has comes back named, with the canvas's headings to choose from (FCV-082).
      const present = sections && new Set(board.nodes.flatMap((node) => headingsOf(node.body).headings.map((heading) => headingKey(heading.text))));
      const unmatched = sections?.filter((name) => !present.has(headingKey(name))) ?? [];
      const missed = unmatched.length ? { unmatched } : {};
      // A body left out of this answer is as the caller last saw it on known_revision, else unseen (FCV-112).
      const now = fingerprint(boardUnits(board));
      const known = known_revision && (recall(key, known_revision) ?? (known_revision === stored ? { stored, board: now, seen: now } : null));
      const lastSeen = known && seenOf(known, now);
      const seen = new Map(now);
      const bodyShown = bodyView(board, bodies, sections);
      const unchanged = known?.stored === stored && changedUnits(lastSeen, now).every((unit) => lastSeen.get(unit) === unseen);
      for (const node of board.nodes) {
        const unit = `node:${node.id}:body`;
        if (node.body && (bodyShown(node).body === undefined || (unchanged && !partial))) seen.set(unit, lastSeen?.get(unit) ?? unseen);
      }
      const revision = handOut(key, stored, now, seen);
      if (unchanged) {
        if (!partial) return text({ revision, unchanged: true, view });
        // Nothing changed since: only the asked bodies or sections, not the structure read before (FCV-082).
        const nodes = board.nodes.map((node) => ({ id: node.id, ...bodyShown(node) })).filter((item) => item.body !== undefined || item.sections);
        return text({ revision, unchanged: true, view, ...lockedView(key, { nodes }), ...missed, ...(unmatched.length && { headings: headingTally(board.nodes) }) });
      }
      const images = {};
      for (const node of board.nodes) {
        if (!isNodeId(node.id)) continue;
        const set = await readSet(path, node.id);
        if (!set.retrieval.length) continue;
        const tally = summary(set);
        images[node.id] = {
          retrieval: tally.retrieval, refine: tally.refine,
          final: node.image ? { file: node.image, code: locate(set, node.image)?.code ?? null } : null,
        };
      }
      // Mentions that name no node and refs on more than one node, only when there are any (FCV-084).
      const problems = Object.entries(refProblems(board.nodes)).filter(([, items]) => items.length);
      return text({
        revision, name: canvas.name, view, ...lockedView(key, readView(board, bodies, sections)),
        ...(partial && { headings: headingTally(board.nodes) }), ...missed,
        ...(problems.length && { ref_problems: Object.fromEntries(problems) }), images,
      });
    },

    async find_text({ project_id, canvas_id, query }) {
      const { board, stored } = await readBoard(project_id, canvas_id);
      const key = `${project_id}/${canvas_id}`;
      const found = findText(board, query);
      // A search shows lines, not whole bodies, and props only where every one of them came back whole (FCV-112).
      const now = fingerprint(boardUnits(board));
      const seen = new Map(now);
      const whole = new Set(found.matches.map((match) => JSON.stringify([match.id, match.field, match.text])));
      for (const [kind, elements] of [["node", board.nodes], ["container", board.containers], ["edge", board.edges]]) {
        for (const { id, body, props } of elements) {
          if (body) seen.set(`${kind}:${id}:body`, unseen);
          if (!props.every((prop) => whole.has(JSON.stringify([id, `props.${prop.key}`, prop.value])))) seen.set(`${kind}:${id}:props`, unseen);
        }
      }
      return text({ revision: handOut(key, stored, now, seen), query, ...lockedView(key, found) });
    },

    copy_nodes: (args) => copyNodes(args, false),
    move_nodes: (args) => copyNodes(args, true),

    async create_project({ name }) {
      const project = await store.createProject({ name });
      return text({ project_id: project.id, name: project.name });
    },

    async rename_project({ project_id, name }) {
      const project = await store.renameProject(project_id, name);
      return text({ project_id: project.id, name: project.name });
    },

    async rename_canvas({ project_id, canvas_id, name }) {
      const canvas = await store.renameCanvas(project_id, canvas_id, name);
      return text({ canvas_id: canvas.id, name: canvas.name });
    },

    async create_canvas({ project_id, name }) {
      const canvas = await store.createCanvas(project_id, { name, board: emptyBoard() });
      const { stored } = await readBoard(project_id, canvas.id);
      return text({ canvas_id: canvas.id, revision: stored });
    },

    async edit_canvas({ project_id, canvas_id, revision, changes }) {
      if (!Object.values(changes).some((value) => Array.isArray(value) ? value.length : value !== undefined)) {
        failWith("invalid_change", "changes: nothing to change was given");
      }
      const { result, ...written } = await writeOnLatest(project_id, canvas_id, revision, (board) => applyChanges(board, changes, store.settings().textLimits.body));
      return text({
        revision: written.revision, created: result.created,
        ...(result.edited.length && { edited: result.edited }), ...(result.frames.length && { frames: result.frames }),
        ...(result.overlaps.length && { overlaps: result.overlaps }),
        ...(written.changed_since_read && { changed_since_read: written.changed_since_read }),
      });
    },

    async list_image_candidates({ project_id, canvas_id, node_id }) {
      const { canvasPath } = await store.storedNode({ projectId: project_id, canvasId: canvas_id, nodeId: node_id });
      const set = await readSet(canvasPath, node_id);
      const { board } = await readBoard(project_id, canvas_id);
      const image = board.nodes.find((node) => node.id === node_id)?.image;
      const retrieval = [];
      for (const item of set.retrieval) {
        const code = retrievalCode(set, item.file);
        retrieval.push({ code, file: item.file, addedAt: item.addedAt, ...await imageInfo(project_id, item.file, code) });
      }
      const refine = [];
      for (const item of finalCandidates(set).filter((entry) => entry.parent)) {
        const addedAt = set.refine[item.parent].find((entry) => entry.file === item.file).addedAt;
        refine.push({ code: item.code, parent: item.parentCode, file: item.file, addedAt, ...await imageInfo(project_id, item.file, item.code) });
      }
      return text({
        node: node_id, retrieval, refine,
        final: image ? { file: image, code: locate(set, image)?.code ?? null } : null,
      });
    },

    // One shared path with the app's own upload (FCV-108): the picture is stored only once the node's set takes it.
    async add_image_candidate({ project_id, canvas_id, node_id, data, mime_type, file, name, generation, extra, refine_of }) {
      if ((data === undefined) === (file === undefined)) failWith("invalid_arguments", "Give data (the picture in base64, with mime_type) or file (a picture already in the project), not both and not neither.");
      if (data !== undefined && mime_type === undefined) failWith("invalid_arguments", "mime_type is required with data: image/png, image/jpeg, image/webp or image/gif.");
      if (file !== undefined && [name, generation, extra].some((value) => value !== undefined)) {
        failWith("invalid_arguments", "name, generation and extra go only with data: a stored picture keeps what it has. To rename it, use rename_image.");
      }
      let body = { file };
      if (data !== undefined) {
        let details;
        try {
          details = validateImageInput({ generation, extra });
        } catch {
          failWith("invalid_image_details");
        }
        body = { data, mimeType: mime_type, ...(name !== undefined && { name: validateImageName(name) }), ...details };
      }
      let added;
      try {
        added = await store.addImageCandidate({ projectId: project_id, canvasId: canvas_id, nodeId: node_id, parent: refine_of }, body);
      } catch (error) {
        // The upload's own checks (base64, format, size) carry no code of their own.
        if (error?.status === 400 && !error.code) failWith("invalid_image");
        throw error;
      }
      const place = locate(added.set, added.file);
      const { name: stored, width, height, download_url } = await imageInfo(project_id, added.file, place?.code);
      return text({
        node: node_id, file: added.file, code: place?.code ?? null, ...(place?.parentCode && { refines: place.parentCode }),
        name: stored, width, height, ...(download_url && { download_url }),
        next: "It is a candidate now, not yet on the card: call set_final_image with this file and a revision from read_canvas to show it there.",
      });
    },

    async set_final_image({ project_id, canvas_id, node_id, file, revision }) {
      const { canvasPath } = await store.storedNode({ projectId: project_id, canvasId: canvas_id, nodeId: node_id });
      const set = await readSet(canvasPath, node_id);
      if (!setFiles(set).includes(file)) failWith("unknown_file");
      const written = await writeOnLatest(project_id, canvas_id, revision, (board) => {
        if (!board.nodes.some((node) => node.id === node_id)) throw Object.assign(new Error("node_not_found"), { code: "node_not_found", missing: node_id });
        return { board: updateContent(board, node_id, { image: file }) };
      });
      return text({
        revision: written.revision, node: node_id, image: { file, code: locate(set, file)?.code ?? null },
        ...(written.changed_since_read && { changed_since_read: written.changed_since_read }),
      });
    },

    async view_image({ project_id, file: asked }) {
      if (!/^[0-9a-f]{8,64}$/.test(asked ?? "")) failWith("file_not_found");
      const { found, caption } = await store.withProjectLock(project_id, async () => {
        const { path } = await store.projectMetadata(project_id);
        const file = await wholeFileId(path, asked);
        const bytes = isFileId(file) && await readFileBytes(path, file, { thumb: true });
        return { found: bytes, caption: bytes && `${file === asked ? "" : `File ${file}. `}${await captionOf(store, path, file, project_id)}` };
      });
      if (!found) failWith("file_not_found");
      return {
        content: [
          { type: "image", data: found.toString("base64"), mimeType: "image/webp" },
          { type: "text", text: caption },
        ],
      };
    },

    async find_images({ project_id, query }) {
      const { path, metas, canvases } = await store.withProjectLock(project_id, async () => {
        const { path } = await store.projectMetadata(project_id);
        const canvases = (await store.listFolders(join(path, "canvases"), "canvas.json")).filter((canvas) => !store.isArchived(canvas));
        return { path, metas: await listFiles(path), canvases };
      });
      // Where each file is used: a node's final image and its candidates, canvas by canvas.
      const uses = new Map();
      for (const canvas of canvases) {
        const board = await store.withProjectLock(project_id, async () => {
          try {
            return store.storedBoard(await store.boardDocument(join(path, "canvases", canvas.id)));
          } catch {
            return null; // A legacy or damaged canvas holds no image to report.
          }
        });
        for (const node of board?.nodes ?? []) {
          const set = await readSet(join(path, "canvases", canvas.id), node.id).catch(() => null);
          for (const file of new Set([...(set ? setFiles(set) : []), ...(node.image ? [node.image] : [])])) {
            const use = { canvas_id: canvas.id, canvas: canvas.name, node_id: node.id, node_title: node.title, code: (set && locate(set, file)?.code) ?? null, final: file === node.image };
            uses.set(file, [...(uses.get(file) ?? []), use]);
          }
        }
      }
      const { total, images } = findImages(metas, uses, query);
      return text({
        total,
        images: images.map(({ meta, used, matchedIn }) => {
          const fallback = meta.original.name || !used[0] ? "" : [used[0].node_title, used[0].code].filter(Boolean).join("-");
          const link = downloadUrl(store, project_id, meta.id, fallback);
          return {
            file: meta.id, name: meta.original.name ?? null, matched_in: matchedIn,
            prompt: (meta.generation.prompt ?? "").slice(0, 200) || null, width: meta.stored.width, height: meta.stored.height,
            used_in: used, ...(link && { download_url: link }),
          };
        }),
        ...(total > images.length && { more: total - images.length, hint: "More images match: add words to narrow the search." }),
        ...(!total && { hint: "No image holds every word. Try fewer or other words, or list_image_candidates for one node's images." }),
      });
    },

    async rename_image({ project_id, file: asked, name }) {
      if (!/^[0-9a-f]{8,64}$/.test(asked ?? "")) failWith("file_not_found");
      const file = await store.withProjectLock(project_id, async () => wholeFileId((await store.projectMetadata(project_id)).path, asked));
      const info = isFileId(file) && await store.renameImage(project_id, file, name);
      if (!info) failWith("file_not_found");
      return text({ file, name: info.original.name ?? null });
    },

    async list_canvas_versions({ project_id, canvas_id }) {
      const { entries, etag } = await store.withProjectLock(project_id, async () => {
        const { path } = await store.canvasMetadata(project_id, canvas_id);
        return { entries: await listHistory(path), etag: store.revision(await store.boardDocument(path)) };
      });
      return text({
        revision: unreadRevision(toRevision(etag)),
        versions: entries.map((entry) => ({ version_id: entry.id, savedAt: entry.savedAt, source: entry.source, nodes: entry.nodes })),
      });
    },

    async restore_canvas_version({ project_id, canvas_id, version_id }) {
      if (!isSnapshotId(version_id)) failWith("snapshot_not_found");
      const snapshot = await store.withProjectLock(project_id, async () => {
        const { path } = await store.canvasMetadata(project_id, canvas_id);
        return readSnapshot(path, version_id);
      });
      if (snapshot === null) failWith("snapshot_not_found");
      // A damaged board cannot be compared, and is the one a restore exists for: it is written over as it is.
      let readable = true;
      try {
        await readBoard(project_id, canvas_id);
      } catch (error) {
        if (error.code !== "invalid_board") throw error;
        readable = false;
      }
      const restored = validateBoard(JSON.parse(snapshot));
      const saved = await store.writeBoard(project_id, canvas_id, readable ? (board) => {
        refuseLocked(`${project_id}/${canvas_id}`, changedUnits(boardUnits(board), boardUnits(restored)));
        return restored;
      } : restored, { source: "mcp", force: true });
      return text({ revision: unreadRevision(toRevision(saved.etag)), restored: version_id });
    },
  };
}

// The whole id of the project's file that `asked` names: all 64 characters, or the first 8 or more when only one
// of the project's files starts so (FCV-083). Returns `asked` when nothing matches, for the caller's not-found.
async function wholeFileId(projectDir, asked) {
  if (isFileId(asked)) return asked;
  const ids = await idsStartingWith(projectDir, asked);
  if (ids.length > 1) failWith("file_ambiguous", undefined, { matches: ids.length });
  return ids[0] ?? asked;
}

// "Image 1a2b3c4d "name" (480×320 thumbnail): Draft-04b of node <id> in canvas "<name>"", the code taken from the
// first candidate list of the project that holds the file.
async function captionOf(store, projectDir, file, projectId) {
  const info = await fileMeta(projectDir, file);
  const saved = (code) => {
    const link = downloadUrl(store, projectId, file, info?.original.name ? "" : code);
    return link ? ` The owner saves it from ${link}` : "";
  };
  const size = `${info?.original.name ? ` ${JSON.stringify(info.original.name)}` : ""}${info ? ` (${info.thumb.width}×${info.thumb.height} thumbnail of ${info.stored.width}×${info.stored.height})` : ""}`;
  const parent = join(projectDir, "canvases");
  for (const canvas of await store.listFolders(parent, "canvas.json")) {
    const dir = join(parent, canvas.id);
    const images = await readdir(join(dir, "images")).catch(() => []);
    for (const name of images) {
      if (!name.endsWith(".json") || !isNodeId(name.slice(0, -5))) continue;
      const set = await readSet(dir, name.slice(0, -5)).catch(() => null);
      const place = set && locate(set, file);
      if (place) return `Image ${file.slice(0, 8)}${size}: candidate ${place.code} of node ${set.node} in canvas "${canvas.name}".${saved(place.code)}`;
    }
  }
  return `Image ${file.slice(0, 8)}${size}.${saved("")}`;
}

// A link the owner opens to save an image under its name (FCV-100), on the address their browser reaches this
// server at; none when the server does not know one. `fallback` names an image that has no name.
function downloadUrl(store, projectId, file, fallback) {
  if (!store.appUrl) return null;
  return `${store.appUrl()}/api/projects/${projectId}/files/${file}/download${fallback ? `?fallback=${encodeURIComponent(fallback)}` : ""}`;
}

// One MCP server for one request; `caller` is FronyAuth's label for the bearer, for the log only.
export function buildServer(store, caller = "local") {
  const server = new Server({ name: "fronycanvas", version: packageInfo.version }, { capabilities: { tools: {} }, instructions });
  const run = handlers(store);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  // One `mcp` line per tool call (FCV-043): the tool, its outcome code, how long it took and, for an edit, how
  // many changes of each kind it carried; the call's id and caller ride along on the lines it causes.
  server.setRequestHandler(CallToolRequestSchema, (request) => withLogContext({ call: newLogId(), caller, tool: request.params.name }, async () => {
    const { name, arguments: args = {} } = request.params;
    const started = performance.now();
    const tool = byName.get(name);
    const problem = tool && schemaError(tool.inputSchema, args);
    let result;
    if (!tool) result = errorResult({ code: "unknown_tool", message: removedTools[name] ?? `There is no tool "${name}". Call help for the list.` }, name);
    else if (problem) result = errorResult({ code: "invalid_arguments", message: `${problem}. See the tool's inputSchema.` }, name);
    else {
      try {
        result = await run[name](args);
      } catch (error) {
        result = errorResult(error, name);
      }
    }
    const outcome = result.isError ? JSON.parse(result.content[0].text).code : "ok";
    const changes = name === "edit_canvas" && typeof args.changes === "object" && args.changes !== null
      ? Object.fromEntries(Object.entries(args.changes).map(([kind, value]) => [kind, Array.isArray(value) ? value.length : 1])) : undefined;
    // find_images logs how many images matched, never the words it was asked (FCV-101).
    const matches = name === "find_images" && !result.isError ? JSON.parse(result.content[0].text).total : undefined;
    log("mcp", "call", {
      project: typeof args.project_id === "string" ? args.project_id : undefined,
      canvas: typeof args.canvas_id === "string" ? args.canvas_id : undefined,
      outcome, ms: Math.round(performance.now() - started), changes, matches,
    }, result.isError && outcome === "internal" ? "error" : result.isError ? "warn" : "info");
    return result;
  }));
  return server;
}

// ---------------------------------------------------------------------------------------------------
// HTTP: CORS on /mcp and the metadata route, the metadata document without auth, and the bearer check.

const reject = (res, status, body, headers = {}) => res.status(status).set({ "Cache-Control": "no-store", ...headers }).json(body);

// POST /mcp, the 405 for every other method and JSON-RPC errors: the same for the FronyAuth listener and for
// local mode. `res.locals.caller` is set before these run.
function serveMcp(app, store) {
  app.post("/mcp", express.json({ limit: "48mb" }), async (req, res, next) => {
    const server = buildServer(store, res.locals.caller);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      next(error);
    }
  });
  // Stateless: no server-initiated stream to GET and no session to DELETE.
  app.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST, OPTIONS").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  });
}

function jsonRpcErrors(error, _req, res, _next) {
  if (error.type === "entity.too.large") return reject(res, 413, { jsonrpc: "2.0", error: { code: -32600, message: "Request too large." }, id: null });
  if (error.type === "entity.parse.failed") return reject(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error." }, id: null });
  log("mcp", "http_error", errorFields(error), "error");
  if (!res.headersSent) reject(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal error." }, id: null });
}

export function mcpApp({ auth, store, verifier = createVerifier(auth) }) {
  const app = express();
  app.disable("x-powered-by");

  // claude.ai web probes from the browser: the preflight passes without a credential and every answer,
  // the 401 and 503 included, is readable cross-origin.
  const cors = (methods) => (req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
    });
    if (req.method !== "OPTIONS") return next();
    res.set({
      "Access-Control-Allow-Methods": methods,
      "Access-Control-Allow-Headers": req.get("Access-Control-Request-Headers") || "*",
      "Access-Control-Max-Age": "600",
    });
    res.sendStatus(204);
  };
  app.use("/mcp", cors("GET, POST, DELETE, OPTIONS"));
  app.use(auth.metadataPath, cors("GET, OPTIONS"));

  app.get(auth.metadataPath, (_req, res) => {
    res.json({ resource: auth.resource, authorization_servers: [auth.issuer], bearer_methods_supported: ["header"], resource_name: "FronyCanvas" });
  });

  app.use("/mcp", async (req, res, next) => {
    const token = /^Bearer\s+(\S+)\s*$/i.exec(req.get("Authorization") ?? "")?.[1];
    let verdict = null;
    try {
      verdict = await verifier.verifyToken(token);
    } catch (error) {
      if (!(error instanceof AuthUnavailable)) return next(error);
      log("auth", "unavailable", { error: error.message }, "error");
      return reject(res, 503, { code: "auth_unavailable", message: "The sign-in service cannot be reached. Try again shortly.", retryable: true }, { "Retry-After": "5" });
    }
    if (!verdict) {
      log("auth", "unauthorized", { token: token ? "inactive" : "missing" }, "warn");
      return reject(res, 401, { code: "unauthorized", message: "Send 'Authorization: Bearer <token>'.", retryable: false }, {
        "WWW-Authenticate": `Bearer resource_metadata="${auth.metadataUrl}"`,
      });
    }
    res.locals.caller = verdict.caller;
    next();
  });

  serveMcp(app, store);
  app.use((_req, res) => reject(res, 404, { code: "not_found", message: "Only /mcp is served here.", retryable: false }));
  app.use(jsonRpcErrors);
  return app;
}

// Local mode (FCV-092): /mcp on the UI's own port with no token and no CORS, mounted after the UI's
// Host and Origin guard, so only programs on this computer reach it and no web page can. Every other
// path falls through to the UI.
export function localMcpApp({ store }) {
  const app = express();
  app.disable("x-powered-by");
  app.use("/mcp", (_req, res, next) => {
    res.locals.caller = "local";
    next();
  });
  serveMcp(app, store);
  app.use(jsonRpcErrors);
  return app;
}

// Starts the MCP listener; resolves to the http.Server so shutdown can close it.
export function startMcp({ port, host, auth, store }) {
  const app = mcpApp({ auth, store });
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, (error) => {
      if (error) return reject(error);
      log("server", "listening", { message: `FronyCanvas MCP is listening on ${host}:${server.address().port}`, host, port: server.address().port });
      resolve(server);
    });
  });
}
