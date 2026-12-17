import assert from "node:assert/strict";
import test from "node:test";
import { backlinks, mentionsOf, refIndex, refOf, refProblems, resolveMention } from "../shared/node-refs.mjs";

const node = (id, body, ref) => ({ id, title: id, body, props: ref === undefined ? [] : [{ key: "ref", value: ref }] });

test("a mention is @name at a line start or after whitespace, outside code, ending where letters stop (FCV-084)", () => {
  const body = [
    "@등대지기 [미소]: 어서 와.",
    "[배경: @부두] 그리고 (@창고) mail@example.com",
    "`@코드` 안은 아니다, @창고이 붙임.",
    "```",
    "@펜스속",
    "```",
    "- @밧줄_1, @밧줄2",
  ].join("\n");
  assert.deepEqual(mentionsOf(body).map(({ ref, tag, line }) => [ref, tag, line]), [
    ["등대지기", "미소", 1], ["부두", null, 2], ["창고이", null, 3], ["밧줄_1", null, 7], ["밧줄2", null, 7],
  ]);
  const [first] = mentionsOf(body);
  assert.equal(body.slice(first.start, first.end), "@등대지기 [미소]");
  const harbour = mentionsOf(body)[1];
  assert.equal(body.slice(harbour.start, harbour.end), "@부두");
});

test("a ref is one name in the ref property; a mention links by exact name, ref_tag first (FCV-084)", () => {
  assert.deepEqual(refOf(node("a", "", " 부두 ")), { ref: "부두", bad: null });
  assert.deepEqual(refOf(node("a", "", "젖은 부두")), { ref: null, bad: "젖은 부두" });
  assert.deepEqual(refOf({ id: "a", body: "", props: [{ key: "REF", value: "부두" }] }), { ref: "부두", bad: null });
  assert.deepEqual(refOf(node("a", "")), { ref: null, bad: null });
  const index = refIndex([node("keeper", "", "등대지기"), node("smile", "", "등대지기_미소"), node("dock", "", "부두"), node("dock2", "", "부두")]);
  assert.deepEqual(resolveMention(index, { ref: "등대지기", tag: "미소" }), { ref: "등대지기_미소", ids: ["smile"] });
  assert.deepEqual(resolveMention(index, { ref: "등대지기", tag: "울음" }), { ref: "등대지기", ids: ["keeper"] });
  assert.deepEqual(resolveMention(index, { ref: "등대지", tag: null }), { ref: "등대지", ids: [] });
  assert.deepEqual(resolveMention(index, { ref: "부두", tag: null }).ids, ["dock", "dock2"]);
});

test("problems list broken mentions, duplicate refs and refs that are not one name; backlinks list each naming line (FCV-084)", () => {
  const nodes = [
    node("script", "@등대지기 [미소]: 안녕.\n[배경: @부두]\n@등대지", undefined),
    node("keeper", "", "등대지기"), node("smile", "", "등대지기_미소"),
    node("dock", "", "부두"), node("dock2", "@등대지기 다시", "부두"), node("odd", "", "젖은 부두"),
  ];
  assert.deepEqual(refProblems(nodes), {
    broken: [{ node: "script", line: 3, ref: "등대지" }],
    duplicates: [{ ref: "부두", nodes: ["dock", "dock2"] }],
    invalid: [{ node: "odd", ref: "젖은 부두" }],
  });
  const links = backlinks(nodes);
  assert.deepEqual(links.get("smile"), [{ node: "script", line: 1 }]);
  assert.deepEqual(links.get("keeper"), [{ node: "dock2", line: 1 }]);
  assert.deepEqual(links.get("dock"), [{ node: "script", line: 2 }]);
  assert.equal(links.get("odd"), undefined);
});
