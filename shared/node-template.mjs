// Node templates (FCV-077): a project's reusable node content and look, kept in <project>/templates.json as
// { schema: 1, templates: [{ id, name, title, type?, body, props, layout }] } and copied into a new node
// whole. A template keeps no image, since file GC counts only boards' references, and no place.
import { validateBoard } from "./board.mjs";
import { textLimitRange, textLimits } from "./board-graph.js";

export const TEMPLATES_SCHEMA = 1;
export const templateLimits = { count: 5, name: 50 };
// The node layout fields a template keeps: its size and look.
export const templateLayoutFields = [
  "width", "height", "fill", "stroke", "color", "fontSize", "fontFamily", "textAlign", "roughness", "strokeWidth", "angle",
  "titleSize", "bodySize",
];

const invalid = (message = "템플릿이 올바르지 않습니다.") => {
  throw Object.assign(new Error(message), { status: 400 });
};

export function templateName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > templateLimits.name) invalid("템플릿 이름은 1~50자로 입력하세요.");
  return name;
}

// A template named `name` from a node and its layout entry, keeping only what a template holds.
export function templateFrom(node, layout, name) {
  return {
    name: name.trim().slice(0, templateLimits.name).trim(),
    title: node.title, ...(node.type !== undefined && { type: node.type }), body: node.body,
    props: node.props.map(({ key, value }) => ({ key, value })),
    layout: Object.fromEntries(templateLayoutFields.filter((field) => layout?.[field] !== undefined).map((field) => [field, layout[field]])),
  };
}

// Checks one template's node part by the board's own rules and the limits of what can be typed in the app, the body by
// the longest the owner could allow: lowering the limit must not make a stored template unreadable (FCV-115).
export function validateTemplate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const keys = ["id", "name", "title", "type", "body", "props", "layout"];
  if (Object.keys(value).some((key) => !keys.includes(key))) invalid();
  const { id, title, type, body, props, layout } = value;
  if (!layout || typeof layout !== "object" || Object.keys(layout).some((field) => !templateLayoutFields.includes(field))) invalid();
  const node = { id: "template", title, body, props, ...(type !== undefined && { type }) };
  validateBoard({
    type: "fronycanvas-board", version: 2, nodes: [node], containers: [], edges: [], decorations: [], start: null, ends: [],
    layout: { template: layout }, files: {}, viewport: { x: 0, y: 0, zoom: 1 },
  });
  if (
    title.length > textLimits.title || body.length > textLimitRange.max || (type !== undefined && type.length > textLimits.type) ||
    props.some((prop) => prop.key.length > textLimits.propKey)
  ) invalid("템플릿의 제목은 50자, 본문은 20000자까지 담을 수 있습니다.");
  if (id !== undefined && (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) invalid();
  return { ...(id !== undefined && { id }), name: templateName(value.name), title, ...(type !== undefined && { type }), body, props, layout };
}

// The stored file, or the list a backup carries: every template valid, ids and names each used once.
export function validateTemplates(value) {
  if (!value || value.schema !== TEMPLATES_SCHEMA || !Array.isArray(value.templates) || value.templates.length > templateLimits.count) invalid();
  const templates = value.templates.map(validateTemplate);
  const ids = new Set(templates.map((template) => template.id));
  const names = new Set(templates.map((template) => template.name));
  if (templates.some((template) => template.id === undefined) || ids.size !== templates.length || names.size !== templates.length) invalid();
  return { schema: TEMPLATES_SCHEMA, templates };
}

export const emptyTemplates = () => ({ schema: TEMPLATES_SCHEMA, templates: [] });
