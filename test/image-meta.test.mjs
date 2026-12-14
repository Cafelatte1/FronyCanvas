import { test } from "node:test";
import assert from "node:assert/strict";
import { IMAGE_META_SCHEMA, generationFields, mergeImageInput, validateImageInput } from "../shared/image-meta.mjs";

const refuses = (input, pattern) => assert.throws(() => validateImageInput(input),
  (error) => error.status === 400 && (!pattern || pattern.test(error.message)));
const full = {
  model: "gpt-image-1", provider: "OpenAI", tool: "Codex CLI", toolVersion: "0.171.0",
  createdAt: "2026-12-14T09:30:00.123+09:00", prompt: "산장", negativePrompt: "글자", seed: 48213,
  size: "1536x1024", quality: "high", style: "watercolor", upscale: 2, references: ["a".repeat(64)],
};

test("the schema is versioned and generationFields names every known key once", () => {
  assert.equal(IMAGE_META_SCHEMA, 1);
  assert.deepEqual(generationFields.map(({ key }) => key).toSorted(), Object.keys(full).toSorted());
});

test("every generation field is optional and accepted at its type", () => {
  assert.deepEqual(validateImageInput({ generation: full }), { generation: full });
  assert.deepEqual(validateImageInput({ generation: {} }), { generation: {} });
  assert.deepEqual(validateImageInput({}), {});
  assert.deepEqual(validateImageInput(), {});
  validateImageInput({ generation: { createdAt: "2026-12-14T09:30Z", seed: -3, upscale: 0.1, prompt: "x".repeat(20_000) } });
});

test("each generation field refuses the wrong type or a value past its limit", () => {
  for (const key of ["model", "provider", "tool", "toolVersion", "size", "quality", "style"]) {
    refuses({ generation: { [key]: 1 } }, new RegExp(key));
    refuses({ generation: { [key]: "x".repeat(201) } });
  }
  refuses({ generation: { prompt: "x".repeat(20_001) } });
  refuses({ generation: { negativePrompt: false } });
  for (const seed of [1.5, Number.MAX_SAFE_INTEGER + 1, "1", NaN]) refuses({ generation: { seed } });
  for (const upscale of [0, 0.09, 16.5, Infinity, "2"]) refuses({ generation: { upscale } });
  for (const createdAt of ["yesterday", "2026-12-14", "2026-13-40T99:99Z", 1_700_000_000]) refuses({ generation: { createdAt } });
  refuses({ generation: { references: ["abc"] } });
  refuses({ generation: { references: "a".repeat(64) } });
  refuses({ generation: { references: Array(11).fill("a".repeat(64)) } });
  refuses({ generation: [] });
  refuses({ generation: null });
});

test("an unknown generation key is refused with its name and a pointer to extra", () => {
  refuses({ generation: { mood: "calm" } }, /"mood".*extra/);
  refuses({ generation: { requestId: "r1" } }, /"requestId"/);
});

test("extra is a flat map of at most 50 trimmed keys with short scalar values", () => {
  assert.deepEqual(validateImageInput({ extra: { " take ": 2, ok: true, note: "x".repeat(2000) } }).extra,
    { take: 2, ok: true, note: "x".repeat(2000) });
  validateImageInput({ extra: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i])) });
  refuses({ extra: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i])) }, /50/);
  refuses({ extra: { "   ": 1 } });
  refuses({ extra: { ["k".repeat(61)]: 1 } });
  refuses({ extra: { a: 1, " a": 2 } });
  refuses({ extra: { note: "x".repeat(2001) } });
  for (const value of [null, {}, [], Infinity]) refuses({ extra: { value } });
  refuses({ extra: [] });
});

test("merging keeps stored keys, lays the new ones over them and records the earlier values", () => {
  const stored = { schema: 1, id: "x", generation: { model: "m", seed: 1 }, extra: { a: 1 } };
  const once = mergeImageInput(stored, { generation: { seed: 2 }, extra: { b: true } }, "T1");
  assert.deepEqual(once.generation, { model: "m", seed: 2 });
  assert.deepEqual(once.extra, { a: 1, b: true });
  assert.deepEqual(once.history, [{ at: "T1", generation: { model: "m", seed: 1 }, extra: { a: 1 } }]);
  assert.equal(mergeImageInput(once, {}, "T2").history.length, 2);
  const many = { ...stored, extra: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i])) };
  assert.throws(() => mergeImageInput(many, { extra: { more: 1 } }, "T"), (error) => error.status === 400);
});
