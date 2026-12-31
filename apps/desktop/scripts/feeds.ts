/**
 * The feeds by which installed apps hear of a release (feed.ts), for the workflows:
 *
 *   merge <out> <latest-mac.yml>…        one for both kinds of Mac, as each build writes its own
 *   share <start|due|0-100> <feed>…      to how many of the installs it is offered: `start` for a new release, `due` for
 *                                        what its age says by now, or as many as a person says. Prints the first one's
 *                                        share from before (`before=`) and whether any is another now (`changed=`)
 */
import { basename } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { feedShare, mergeFeeds, ROLLOUT_START, rolloutStartedAt, scheduledShare, stageFeed } from "./feed.ts";

const [what, to, ...feeds] = process.argv.slice(2);
if (!to || feeds.length === 0) throw new Error("usage: bun scripts/feeds.ts <merge <out>|share <start|due|0-100>> <feed>…");
if (what === "merge") writeFileSync(to, mergeFeeds(feeds.map((name) => ({ name, text: readFileSync(name, "utf8") }))));
else if (what === "share" && /^(?:start|due|\d+)$/.test(to)) {
  const now = new Date();
  let changed = false;
  for (const [i, file] of feeds.entries()) {
    const text = readFileSync(file, "utf8"), share = feedShare(text, file), next = to === "start" ? ROLLOUT_START : to === "due" ? scheduledShare(share, rolloutStartedAt(text, file), now) : Number(to);
    if (i === 0) console.log(`before=${share}`);
    console.error(`${basename(file)}: ${share}% -> ${next}%`);
    if (next === share && to !== "start") continue;
    writeFileSync(file, stageFeed(text, file, next, to === "start" ? now : undefined));
    changed = true;
  }
  console.log(`changed=${changed}`);
} else throw new Error(`There is no ${what} ${to}`);
