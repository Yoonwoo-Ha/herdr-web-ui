import { machinePath } from "../../../../packages/protocol/machines.ts";
import type { ConversationPart } from "../../../../packages/protocol/protocol.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import type { Translate } from "./i18n.ts";
import { attachmentFileName, mentionFileName } from "./imageViewer.ts";
import { folderPattern, pasteFolder } from "./pasteFolders.ts";
import { toolDisplayName } from "./toolVerbs.ts";
import { uploadedImageUrl } from "./uploadedImages.ts";
import type { GalleryImage } from "./imageViewer.ts";
import type { WorkImage } from "./workImages.ts";

export function toolGalleryImage(machineId: string, paneId: string, image: WorkImage, t: Translate): GalleryImage {
  return {
    src: machinePath(machineId, `pane/conversation/image?${new URLSearchParams({ pane_id: paneId, ref: image.ref }).toString()}`),
    name: t("Image {n} from {tool}", { n: image.ordinal + 1, tool: toolDisplayName(image.part.name) }),
    file: attachmentFileName(image.mediaType, image.ordinal),
  };
}

const MENTION = /(?:^|\s)@((?:\/|[a-z]:[\\/])(?:(?:(?!\s(?:@\S|[\\/]|~[\\/]|[a-z]:[\\/]))[^\r\n\t]){0,1024}?[\\/]\.ovis[\\/][^\s\\/]*-\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpe?g|gif|webp)(?=\s|$)|(?:(?!\s(?:@\S|[\\/]|~[\\/]|[a-z]:[\\/])|\.(?:png|jpe?g|gif|webp)\s)[^\r\n\t]){0,1024}?[\\/][^\s\\/]*-\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpe?g|gif|webp)(?=\s|$))|\S+\.(?:png|jpe?g|gif|webp)(?=\s|$))/gi;
const uploadsUnder = new Map<string, RegExp>();

/** The folder is matched as its server wrote it, case and all: MENTION's `i` would let a different folder in. */
function uploadPattern(folder: string): RegExp {
  let pattern = uploadsUnder.get(folder);
  if (pattern === undefined) {
    pattern = new RegExp(String.raw`(^|\s)@(${folderPattern(folder)}[\\/][^\s\\/]*-\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpe?g|gif|webp))(?=\s|$)`, "g");
    uploadsUnder.set(folder, pattern);
  }
  return pattern;
}

function mentionedPaths(text: string, folder: string | undefined): { at: number; path: string }[] {
  const found: { at: number; path: string }[] = [];
  const rest = folder ? text.replace(uploadPattern(folder), (whole: string, lead: string, path: string, at: number) => {
    found.push({ at, path });
    return lead + " ".repeat(whole.length - lead.length);
  }) : text;
  for (const match of rest.matchAll(MENTION)) found.push({ at: match.index, path: match[1] ?? "" });
  return found.sort((a, b) => a.at - b.at);
}

/**
 * An image a message's words name, as its thumbnails read it: `start`..`end` spans its `@path`, and `n` is
 * its 1-based number among the message's images, the `[Image #n]` its chip and its thumbnail both show.
 */
export interface ImageMention { start: number; end: number; path: string; n: number }

/**
 * Every image `text` names, in order, numbered after the message's `attached` images: the one reading the
 * thumbnails, the chips in a sent message and the waiting row share, so their numbers always agree.
 * Uploads insert an unquoted absolute path, and the pane's cwd may hold spaces (an iCloud folder).
 * A path with spaces counts only in the shape an upload takes (apps/host/services/files/paste.ts: `<name>-<YYYYMMDD>-
 * <HHMMSS>-<8 hex>.<ext>`), so prose after another @mention never reads as a file; it stops at a
 * line break, the next mention or path (a folder's " @" followed by a space is part of it), as
 * lib/tabLabels.ts reads it, and is bounded so a long line stays quick to scan.
 */
export function imageMentions(machineId: string, text: string, attached = 0): ImageMention[] {
  const numbers = new Map<string, number>();
  return mentionedPaths(text, pasteFolder(machineId)).map(({ at, path }) => {
    // `at` is the match's start, the space before the `@` included
    const start = text.indexOf("@", at);
    let n = numbers.get(path);
    if (n === undefined) numbers.set(path, n = attached + numbers.size + 1);
    return { start, end: start + 1 + path.length, path, n };
  });
}

export type ImageSplit = string | ImageMention;

/** The words of a message whose images are held as tokens: see `imageMentionTokens`. */
export interface ImageTokens { source: string; split: (text: string) => ImageSplit[]; token: (mention: ImageMention) => string; restore: (value: string) => string }

// U+FFFC stands in for an object in text, and Markdown reads it, with the digits, as part of a word
const TOKEN = /\uFFFC(\d+)\uFFFC/g;

/**
 * `text` with each image `mentions` names (imageMentions) held as one token, so Markdown cannot cut a path holding
 * `__` or `*` apart: `split` turns the tokens in any part of `source` back into the images, in place, `token`
 * gives an image's own token, and `restore` puts the path back as typed, for a copy of the words a token
 * landed in. Every other path stays as typed. Null when the message names no image.
 */
export function imageMentionTokens(text: string, mentions: readonly ImageMention[]): ImageTokens | null {
  if (mentions.length === 0) return null;
  const tokenAt = (index: number): string => `\uFFFC${index}\uFFFC`;
  const source = mentions.reduceRight((rest, mention, index) => rest.slice(0, mention.start) + tokenAt(index) + rest.slice(mention.end), text);
  const split = (words: string): ImageSplit[] => {
    const out: ImageSplit[] = [];
    let cursor = 0;
    for (const match of words.matchAll(TOKEN)) {
      const mention = mentions[Number(match[1])];
      if (mention === undefined) continue;
      if (match.index > cursor) out.push(words.slice(cursor, match.index));
      out.push(mention);
      cursor = match.index + match[0].length;
    }
    if (cursor < words.length || out.length === 0) out.push(words.slice(cursor));
    return out;
  };
  const restore = (value: string): string => value.replace(TOKEN, (token: string, index: string) => {
    const mention = mentions[Number(index)];
    return mention === undefined ? token : text.slice(mention.start, mention.end);
  });
  return { source, split, token: (mention) => tokenAt(mentions.findIndex((held) => held.start === mention.start)), restore };
}

/** A user message's images, attachments first, the images its words name, and whether it has words besides them. */
export function userMessageImages(machineId: string, paneId: string, parts: readonly ConversationPart[], text: string, t: Translate): { images: GalleryImage[]; mentions: ImageMention[]; words: boolean } {
  const pasted = parts.filter((part): part is Extract<ConversationPart, { kind: "image" }> => part.kind === "image");
  const mentions = imageMentions(machineId, text, pasted.length);
  const mentioned = [...new Set(mentions.map((mention) => mention.path))];
  const words = mentions.reduceRight((rest, mention) => rest.slice(0, mention.start) + rest.slice(mention.end), text).trim() !== "";
  const images = [
    ...pasted.map((part, index): GalleryImage => ({
      src: machinePath(machineId, `pane/conversation/image?${new URLSearchParams({ pane_id: paneId, ref: part.ref }).toString()}`),
      name: t("Attached image"),
      file: attachmentFileName(part.media_type, index),
    })),
    // an image this page just uploaded draws from its own copy, with no fetch to wait for (lib/uploadedImages.ts)
    ...mentioned.map((path): GalleryImage => ({ src: uploadedImageUrl(machineId, paneId, path) ?? host.files.fileUrl(path, paneId, machineId), name: path, file: mentionFileName(path) })),
  ];
  return { images, mentions, words };
}
