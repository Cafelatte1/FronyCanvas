// Metadata of a stored image (FCV-023): the shape of files/<id>.json and the rules for its
// caller-supplied parts, `generation` and `extra`. Pure, so the server and the client share it.
export const IMAGE_META_SCHEMA = 1;

const sha256 = /^[0-9a-f]{64}$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// Every known `generation` key with its type; anything else belongs in `extra`.
export const generationFields = [
  { key: "model", type: "string", maxLength: 200 },
  { key: "provider", type: "string", maxLength: 200 },
  { key: "tool", type: "string", maxLength: 200 },
  { key: "toolVersion", type: "string", maxLength: 200 },
  { key: "createdAt", type: "datetime" },
  { key: "prompt", type: "string", maxLength: 20_000 },
  { key: "negativePrompt", type: "string", maxLength: 20_000 },
  { key: "seed", type: "integer" },
  { key: "size", type: "string", maxLength: 200 },
  { key: "quality", type: "string", maxLength: 200 },
  { key: "style", type: "string", maxLength: 200 },
  { key: "upscale", type: "number", min: 0.1, max: 16 },
  { key: "references", type: "sha256[]", maxItems: 10 },
];
const fields = new Map(generationFields.map((field) => [field.key, field]));
const extraLimits = { keys: 50, keyLength: 60, stringLength: 2000 };

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validField(field, value) {
  switch (field.type) {
    case "string": return typeof value === "string" && value.length <= field.maxLength;
    case "datetime": return typeof value === "string" && isoDateTime.test(value) && !Number.isNaN(Date.parse(value));
    case "integer": return Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max;
    case "sha256[]": return Array.isArray(value) && value.length <= field.maxItems &&
      value.every((item) => typeof item === "string" && sha256.test(item));
  }
  return false;
}

const fieldRule = {
  string: (field) => `${field.maxLength}자 이하의 문자열`,
  datetime: () => "ISO 8601 날짜-시간 문자열",
  integer: () => "안전한 범위의 정수",
  number: (field) => `${field.min}~${field.max} 사이의 숫자`,
  "sha256[]": (field) => `sha256 id ${field.maxItems}개 이하의 배열`,
};

function validateGeneration(generation) {
  if (!record(generation)) fail("generation은 객체여야 합니다.");
  const clean = {};
  for (const [key, value] of Object.entries(generation)) {
    const field = fields.get(key);
    if (!field) fail(`generation에 알 수 없는 항목 "${key}"이 있습니다. 정해진 항목이 없는 값은 extra에 넣으세요.`);
    if (value === undefined) continue;
    if (!validField(field, value)) fail(`generation.${key}은 ${fieldRule[field.type](field)}여야 합니다.`);
    clean[key] = Array.isArray(value) ? [...value] : value;
  }
  return clean;
}

function validateExtra(extra) {
  if (!record(extra)) fail("extra는 객체여야 합니다.");
  const clean = {};
  for (const [rawKey, value] of Object.entries(extra)) {
    const key = rawKey.trim();
    if (!key || key.length > extraLimits.keyLength) fail(`extra의 키는 1~${extraLimits.keyLength}자여야 합니다.`);
    if (Object.hasOwn(clean, key)) fail(`extra에 같은 키 "${key}"가 두 번 있습니다.`);
    if (value === undefined) continue;
    const valid = (typeof value === "string" && value.length <= extraLimits.stringLength) ||
      (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
    if (!valid) fail(`extra.${key}는 ${extraLimits.stringLength}자 이하의 문자열, 숫자 또는 true/false여야 합니다.`);
    clean[key] = value;
  }
  if (Object.keys(clean).length > extraLimits.keys) fail(`extra에는 키를 ${extraLimits.keys}개까지 넣을 수 있습니다.`);
  return clean;
}

// Returns the cleaned { generation?, extra? }, or throws an Error with `status: 400`.
export function validateImageInput({ generation, extra } = {}) {
  const clean = {};
  if (generation !== undefined) clean.generation = validateGeneration(generation);
  if (extra !== undefined) clean.extra = validateExtra(extra);
  return clean;
}

// Merges a validated input over stored metadata key by key and records the earlier values in
// `history`. Validates the merged `extra` again for its key limit.
export function mergeImageInput(meta, input, at) {
  return {
    ...meta,
    generation: { ...meta.generation, ...input.generation },
    extra: validateExtra({ ...meta.extra, ...input.extra }),
    history: [...(meta.history ?? []), { at, generation: meta.generation ?? {}, extra: meta.extra ?? {} }],
  };
}

// An image's name (FCV-099) is `original.name`, which an upload gives and a rename replaces: one line, trimmed,
// at most `imageNameLimit` characters (older uploads may hold up to 500). "" clears it, and the app and MCP
// then show the node's Draft code instead.
export const imageNameLimit = 100;
export function validateImageName(name) {
  const clean = typeof name === "string" ? name.trim() : null;
  if (clean === null || clean.length > imageNameLimit || /[\u0000-\u001f\u007f]/.test(clean)) {
    throw Object.assign(new Error(`이미지 이름은 한 줄로 ${imageNameLimit}자까지 쓸 수 있습니다.`), { status: 400, code: "invalid_name" });
  }
  return clean;
}

export function renamedMeta(meta, name) {
  const { name: _previous, ...original } = meta.original;
  return { ...meta, original: name ? { ...original, name } : original };
}

const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const isTime = (value) => typeof value === "string" && isoDateTime.test(value) && !Number.isNaN(Date.parse(value));
const onlyKeys = (value, required, optional = []) => record(value) &&
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const originalTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];

// Checks a whole stored files/<id>.json (as file-store's put writes it) without changing it, for
// metadata that comes from outside, such as a backup archive (FCV-026). Throws a 400 when it is off.
export function validateImageMeta(meta) {
  const invalid = () => fail("이미지 메타데이터 형식이 올바르지 않습니다.");
  if (!onlyKeys(meta, ["schema", "id", "stored", "thumb", "original", "generation", "extra"], ["history"]) ||
    meta.schema !== IMAGE_META_SCHEMA || typeof meta.id !== "string" || !sha256.test(meta.id)) invalid();
  const { stored, thumb, original } = meta;
  if (!onlyKeys(stored, ["mimeType", "width", "height", "bytes", "quality", "storedAt"]) || stored.mimeType !== "image/webp" ||
    ![stored.width, stored.height, stored.bytes].every(positiveInt) ||
    !Number.isSafeInteger(stored.quality) || stored.quality < 1 || stored.quality > 100 || !isTime(stored.storedAt)) invalid();
  if (!onlyKeys(thumb, ["mimeType", "width", "height", "bytes"]) || thumb.mimeType !== "image/webp" ||
    ![thumb.width, thumb.height, thumb.bytes].every(positiveInt)) invalid();
  if (!onlyKeys(original, ["mimeType", "bytes"], ["name"]) || !originalTypes.includes(original.mimeType) ||
    !positiveInt(original.bytes) || (original.name !== undefined && (typeof original.name !== "string" || original.name.length > 500))) invalid();
  validateGeneration(meta.generation);
  validateExtra(meta.extra);
  if (meta.history !== undefined) {
    if (!Array.isArray(meta.history)) invalid();
    for (const entry of meta.history) {
      if (!onlyKeys(entry, ["at", "generation", "extra"]) || !isTime(entry.at)) invalid();
      validateGeneration(entry.generation);
      validateExtra(entry.extra);
    }
  }
  return meta;
}
