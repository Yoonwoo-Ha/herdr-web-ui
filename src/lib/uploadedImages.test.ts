import { expect, test } from "bun:test";

import { userMessageImages } from "./chatImages.ts";
import { rememberUploadedImage, uploadedImagesChanged, uploadedImagesRevision, uploadedImageUrl } from "./uploadedImages.ts";

const t = ((key: string) => key) as Parameters<typeof userMessageImages>[4];
const path = "/work/.ovis/paste-20261202-080000-0a1b2c3d.png";

test("a user turn draws an image this page uploaded from its own copy, and others from the server", () => {
  rememberUploadedImage("local", "p1", path, new Blob(["png"], { type: "image/png" }));
  const [image] = userMessageImages("local", "p1", [], `look @${path}`, t).images;
  expect(image?.src.startsWith("blob:")).toBe(true);
  // another pane's turn naming the same path is not this upload
  expect(userMessageImages("local", "p2", [], `look @${path}`, t).images[0]?.src.startsWith("blob:")).toBe(false);
});

test("a file the browser cannot draw is left to the server", () => {
  rememberUploadedImage("local", "p1", "/work/.ovis/IMG-20261202-080000-0a1b2c3d.heic", new Blob(["heic"], { type: "image/heic" }));
  rememberUploadedImage("local", "p1", "/work/.ovis/site.zip", new Blob(["zip"], { type: "application/zip" }));
  expect(uploadedImageUrl("local", "p1", "/work/.ovis/IMG-20261202-080000-0a1b2c3d.heic")).toBeNull();
  expect(uploadedImageUrl("local", "p1", "/work/.ovis/site.zip")).toBeNull();
});

test("a JPEG is left to the server: the upload sends it re-encoded or without its metadata, not the picked bytes", () => {
  rememberUploadedImage("local", "p1", "/work/.ovis/photo-20261202-080000-0a1b2c3d.jpg", new Blob(["jpeg"], { type: "image/jpeg" }));
  expect(uploadedImageUrl("local", "p1", "/work/.ovis/photo-20261202-080000-0a1b2c3d.jpg")).toBeNull();
});

test("letting an upload go tells the turns still showing it, which then draw the server's copy", () => {
  const told: number[] = [];
  const stop = uploadedImagesChanged(() => told.push(uploadedImagesRevision()));
  rememberUploadedImage("n", "p", "/w/first.png", new Blob(["x"], { type: "image/png" }));
  expect(told).toEqual([]);
  for (let i = 0; i < 24; i++) rememberUploadedImage("n", "p", `/w/${i}.png`, new Blob(["x"], { type: "image/png" }));
  stop();
  expect(told.length).toBeGreaterThan(0);
  expect(userMessageImages("n", "p", [], "look @/w/first.png", t).images[0]?.src.startsWith("blob:")).toBe(false);
});

test("only the last uploads are kept", () => {
  for (let i = 0; i < 30; i++) rememberUploadedImage("m", "p", `/w/${i}.png`, new Blob(["x"], { type: "image/png" }));
  expect(uploadedImageUrl("m", "p", "/w/0.png")).toBeNull();
  expect(uploadedImageUrl("m", "p", "/w/29.png")).not.toBeNull();
});
