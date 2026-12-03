import { describe, expect, it } from "bun:test";
import { imageMentions } from "./chatImages.ts";
import { imageMention, insertMentionAt, placedMention } from "./compose.ts";
import { ImageLabels, imageLabel, labelsUpload } from "./imageLabels.ts";

const path = (name: string) => `/tmp/proj/.ovis/${name}-20261116-101010-0123abcd.png`;

/** the box after `labels` put an image's label in at `at`, as the composer does */
function put(labels: ImageLabels, box: string, at: number, name: string): string {
  const n = labels.next(labels.draft(box));
  const mention = `${imageLabel(n)} `;
  const next = insertMentionAt(box, mention, at);
  labels.place(box, next.text, placedMention(next, mention), path(name), n);
  // the box writes it next, as the composer's insertMention does
  labels.draft(next.text, box);
  return next.text;
}

describe("image labels in the message box", () => {
  it("is the label the sent message's chip shows", () => {
    expect(imageLabel(3)).toBe("[Image #3]");
  });

  it("labels only an uploaded image: another file stays its path", () => {
    expect(labelsUpload("pc", path("a"))).toBe(true);
    expect(labelsUpload("pc", "/tmp/proj/.ovis/doc-20261116-101010-0123abcd.pdf")).toBe(false);
    expect(labelsUpload("pc", "/home/me/shot.png")).toBe(false);
  });

  it("numbers a saved draft's uploads in reading order, as the sent message does, and saves the box back as it was", () => {
    const labels = new ImageLabels("pc");
    const saved = `${imageMention(path("a"))}and ${imageMention(path("b"))}why?`;
    const box = labels.box(saved);
    expect(box).toBe("[Image #1] and [Image #2] why?");
    expect(imageMentions("pc", saved).map(({ n }) => n)).toEqual([1, 2]);
    expect(labels.draft(box)).toBe(saved);
    expect(labels.draft(`${box} not?`, box)).toBe(`${saved} not?`);
  });

  it("numbers a new image after the images the draft holds, never after a label typed as text", () => {
    const labels = new ImageLabels("pc");
    let box = labels.box("[Image #4] and @/home/me/shot.png ");
    box = put(labels, box, box.length, "a");
    expect(box).toBe("[Image #4] and @/home/me/shot.png [Image #2] ");
    expect(labels.draft(box)).toBe(`[Image #4] and @/home/me/shot.png @${path("a")} `);
  });

  it("keeps a label typed by hand as text beside the image of the same number", () => {
    const labels = new ImageLabels("pc");
    let box = labels.box("[Image #1] means");
    box = put(labels, box, box.length, "a");
    expect(box).toBe("[Image #1] means [Image #1] ");
    expect(labels.draft(box)).toBe(`[Image #1] means @${path("a")} `);
  });

  it("drops an image whose label was edited or deleted, keeps it as text when typed again, and brings it back on an undo", () => {
    const labels = new ImageLabels("pc");
    const box = put(labels, labels.box("look"), 4, "a");
    expect(box).toBe("look [Image #1] ");
    expect(labels.draft("look [Image #1 ", box)).toBe("look [Image #1 ");
    expect(labels.draft("look ", box)).toBe("look ");
    expect(labels.draft("look again [Image #1]", "look ")).toBe("look again [Image #1]");
    expect(labels.draft(box, "look again [Image #1]")).toBe(box);
    expect(labels.draft(box, "look again [Image #1]", { history: "undo" })).toBe(`look @${path("a")} `);
  });

  it("brings labels back by the history the box went through, not by its text alone", () => {
    const labels = new ImageLabels("pc");
    const box = put(labels, labels.box("look"), 4, "a");
    expect(labels.draft("look ", box)).toBe("look ");
    expect(labels.draft(box, "look ")).toBe(box);
    expect(labels.draft("look ", box, { history: "undo" })).toBe("look ");
    expect(labels.draft(box, "look ", { history: "redo" })).toBe(box);
    expect(labels.draft("look ", box, { history: "undo" })).toBe("look ");
    expect(labels.draft(box, "look ", { history: "undo" })).toBe(`look @${path("a")} `);
    expect(labels.draft("look ", box, { history: "redo" })).toBe("look ");
  });

  it("follows the edit the box made: a label typed after the image's own is text when the image's is taken out", () => {
    const labels = new ImageLabels("pc");
    const box = put(labels, labels.box(""), 0, "a");
    const typed = "[Image #1] [Image #1]";
    expect(labels.draft(typed, box)).toBe(`@${path("a")} [Image #1]`);
    expect(labels.draft("[Image #1]", typed, { edit: { start: 0, removed: 11, inserted: 0 } })).toBe("[Image #1]");
  });

  it("keeps an image's number when one before it is deleted", () => {
    const labels = new ImageLabels("pc");
    let box = put(labels, labels.box(""), 0, "a");
    box = put(labels, box, box.length, "b");
    expect(box).toBe("[Image #1] [Image #2] ");
    const left = "[Image #2] ";
    expect(labels.draft(left, box)).toBe(`@${path("b")} `);
    expect(labels.box(`@${path("b")} `)).toBe(left);
  });

  it("brings back no image it forgot, by an undo or otherwise", () => {
    const labels = new ImageLabels("pc");
    const box = put(labels, labels.box("left "), 5, "a");
    labels.forget(path("a"));
    expect(labels.draft(box, "left ")).toBe(box);
    const other = put(labels, labels.box(""), 0, "b");
    labels.keepOnly("");
    expect(labels.draft(other)).toBe(other);
  });
});
