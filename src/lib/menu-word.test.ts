import assert from "node:assert/strict";
import test from "node:test";
import { Packer } from "docx";
import { createMenuWord, menuWordFilename } from "./menu-word.ts";

test("exports an editable Word package with a dated filename", async () => {
  const date = "2026-12-15";
  const doc = createMenuWord({
    date,
    first_courses: ["Ensalada a tu manera", "Judiones", "Berenjena", "Arroz"],
    second_courses: ["Pollo", "Yakitori", "Albóndigas"]
  });
  const result = await Packer.toBlob(doc);
  assert.equal(result.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const data = Buffer.from(await result.arrayBuffer());
  assert.equal(data.readUInt32LE(0), 0x04034b50);
  assert.ok(data.includes(Buffer.from("word/document.xml")));
  assert.equal(menuWordFilename(date), "matica-menu-2026-12-15.docx");
});
