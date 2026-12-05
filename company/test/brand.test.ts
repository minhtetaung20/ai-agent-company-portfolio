import assert from "node:assert/strict";
import { test } from "node:test";

// @ts-expect-error plain browser module without types
import { BRAND, chapterTimes } from "../public/brand.js";

test("brand pack: one name and palette; chapter lower-thirds start at their narration line's shot", () => {
  assert.equal(BRAND.name, "BATTLE ATLAS");
  const board = { chapters: [{ title: "A Kingdom of Fortresses", line: 1 }, { title: "The Tang Alliance", line: 3 }, { title: "Lost", line: 99 }], shots: [{ number: 1, start: 0 }, { number: 2, start: 6 }, { number: 3, start: 11.5 }] };
  assert.deepEqual(chapterTimes(board), [{ title: "A Kingdom of Fortresses", start: 0 }, { title: "The Tang Alliance", start: 11.5 }]);
  assert.deepEqual(chapterTimes({ shots: [] }), []);
});
