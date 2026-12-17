import assert from "node:assert/strict";
import test from "node:test";
import { headingKey, headingTally, headingsOf, sectionOfLine, sectionsOf } from "../shared/markdown-sections.mjs";

const body = [
  "도입 문단.",
  "## 장소",
  "부두 창고.",
  "### 세부",
  "녹슨 기중기.",
  "",
  "## 소품 ##",
  "- 손전등",
  "```md",
  "## 코드 속 제목",
  "```",
  "#해시태그",
  "##",
  "~~~",
  "# 물결 펜스 속",
  "~~~",
  "## Notes",
  "끝.",
  "",
].join("\n");

test("headings are ATX lines outside fenced code, closing #s dropped (FCV-082)", () => {
  assert.deepEqual(headingsOf(body).headings, [
    { level: 2, text: "장소", line: 2 }, { level: 3, text: "세부", line: 4 }, { level: 2, text: "소품", line: 7 }, { level: 2, text: "Notes", line: 17 },
  ]);
  assert.deepEqual(headingsOf("## 윈도우 줄\r\n본문").headings, [{ level: 2, text: "윈도우 줄", line: 1 }]);
  assert.equal(headingKey("##  Big   Notes "), "big notes");
});

test("a section runs to the next heading of the same or a higher level and is the body's own text (FCV-082)", () => {
  const place = sectionsOf(body, new Set(["장소"]));
  assert.deepEqual(place, [{ heading: "## 장소", line: 2, text: "## 장소\n부두 창고.\n### 세부\n녹슨 기중기." }]);
  assert.ok(body.includes(place[0].text));
  // Level and case are ignored; a fence inside the section stays in it; trailing blank lines are left out.
  assert.deepEqual(sectionsOf(body, new Set(["세부", "소품", "notes"])).map((item) => [item.heading, item.line, item.text]), [
    ["### 세부", 4, "### 세부\n녹슨 기중기."],
    ["## 소품", 7, "## 소품 ##\n- 손전등\n```md\n## 코드 속 제목\n```\n#해시태그\n##\n~~~\n# 물결 펜스 속\n~~~"],
    ["## Notes", 17, "## Notes\n끝."],
  ]);
  // A wanted section inside one already given is not given twice; no heading, no section.
  assert.deepEqual(sectionsOf(body, new Set(["장소", "세부"])).map((item) => item.heading), ["## 장소"]);
  assert.deepEqual(sectionsOf("제목 없는 본문", new Set(["장소"])), []);
});

test("the heading tally counts nodes, not lines, most first, and a line knows its heading (FCV-082)", () => {
  const nodes = [{ body }, { body: "## 소품\n- 밧줄\n## 소품\n- 칼" }, { body: "그냥 글" }];
  assert.deepEqual(headingTally(nodes), [
    { heading: "## 소품", nodes: 2 }, { heading: "## 장소", nodes: 1 }, { heading: "### 세부", nodes: 1 }, { heading: "## Notes", nodes: 1 },
  ]);
  const { headings } = headingsOf(body);
  assert.equal(sectionOfLine(headings, 1), null);
  assert.equal(sectionOfLine(headings, 5), "### 세부");
  assert.equal(sectionOfLine(headings, 8), "## 소품");
});
