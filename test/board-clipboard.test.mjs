import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyBoard } from "../server/board.mjs";
import { clipboardText, readClipboardText } from "../src/board-clipboard.js";

test("copied selections use the FronyCanvas prefix and MyCanvas copies still paste", () => {
  const board = emptyBoard();
  assert.ok(clipboardText(board).startsWith("FronyCanvas selection v1\n"));
  const legacy = readClipboardText("MyCanvas selection v1\n" + JSON.stringify({ ...board, type: "mycanvas-board" }));
  assert.equal(legacy?.type, "fronycanvas-board");
  assert.equal(readClipboardText("plain text"), null);
});
