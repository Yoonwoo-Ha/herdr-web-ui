import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** One file of a release as GitHub's API reports it, and its bytes. */
export interface FakeAsset { id: number; name: string; size: number; digest: string | null; state: "uploaded" | "starter"; bytes: string }

const sha256 = (bytes: string): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
class Refused extends Error {}

/**
 * A release on GitHub for a workflow's real step, reached through a `gh` of its own: the calls the steps make, with GitHub's
 * rules. A name is taken once (422), an upload under `--clobber` deletes the file of that name there is at that moment, as gh
 * does, and a file is deleted by its id. `between` runs before each request that reads or changes the release, numbered from
 * 0: another run's change. From request `dies` on every request fails, as for a job that stopped, and an upload cut off there
 * leaves the `starter` file GitHub documents.
 */
export class FakeRelease {
  readonly assets = new Map<string, FakeAsset>();
  readonly deleted: FakeAsset[] = [];
  readonly calls: string[] = [];
  between: ((request: number, release: FakeRelease) => void) | undefined;
  dies = Infinity;
  requests = 0;
  latest = "v0.0.1";
  private nextId = 1000;
  private readonly server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
    const [cwd, ...args] = (await request.text()).split("\0").slice(0, -1);
    this.calls.push(args.join(" "));
    try {
      return new Response(this.answer(cwd!, args));
    } catch (error) {
      if (error instanceof Refused) return new Response(`${error.message}\n`, { status: 400 });
      throw error;
    }
  } });

  constructor(readonly tag: string, assets: Record<string, string> = {}) {
    for (const [name, bytes] of Object.entries(assets)) this.put(name, bytes);
  }

  /** What anyone else does to the release: the file of this name is there with these bytes, whatever was there. */
  put(name: string, bytes: string, over: Partial<FakeAsset> = {}): FakeAsset {
    const asset: FakeAsset = { id: this.nextId++, name, size: bytes.length, digest: sha256(bytes), state: "uploaded", bytes, ...over };
    this.assets.set(name, asset);
    return asset;
  }

  held(): Record<string, string> {
    return Object.fromEntries([...this.assets.values()].filter((asset) => asset.state === "uploaded").map((asset) => [asset.name, asset.bytes]));
  }

  /** The PATH folder with this release's `gh`, written under `dir`. */
  bin(dir: string): string {
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "gh"), [
      "#!/bin/bash",
      "set -o pipefail",
      'jq="" args=("$@")',
      'while [ $# -gt 0 ]; do [ "$1" != --jq ] || jq=$2; shift; done',
      `answer() { printf '%s\\0' "$PWD" "\${args[@]}" | curl -sS --fail-with-body --data-binary @- http://127.0.0.1:${this.server.port}/; }`,
      'if ! out=$(answer); then echo "$out" >&2; exit 1; fi',
      '[ -n "$out" ] || exit 0',
      'if [ -n "$jq" ]; then jq -r "$jq" <<<"$out"; else printf "%s\\n" "$out"; fi',
    ].join("\n") + "\n", { mode: 0o755 });
    return bin;
  }

  stop(): void { void this.server.stop(true); }

  private request(): void {
    if (this.requests >= this.dies) throw new Refused("the job stopped here");
    this.between?.(this.requests, this);
    this.requests++;
  }

  private answer(cwd: string, args: string[]): string {
    const command = args.slice(0, 2).join(" ");
    const view = () => JSON.stringify({ id: 1, tag_name: this.tag, isDraft: false, assets: [...this.assets.values()].map((asset) => ({ ...asset, bytes: undefined })) });
    if (command === "release view") { this.request(); return view(); }
    if (command === "release edit") return "";
    if (command === "release download") return this.download(cwd, args);
    if (command === "release upload") return this.upload(cwd, args);
    if (args[0] !== "api") throw new Error(`gh ${args.join(" ")}: not a call this release answers`);
    const path = args.find((arg) => arg.startsWith("repos/"))!;
    const id = /\/releases\/assets\/(\d+)$/.exec(path)?.[1];
    if (id !== undefined && args.includes("DELETE")) {
      this.request();
      const asset = [...this.assets.values()].find((candidate) => candidate.id === Number(id));
      if (!asset) throw new Refused("gh: Not Found (HTTP 404)");
      this.remove(asset);
      return "";
    }
    if (path.endsWith(`/releases/tags/${this.tag}`)) { this.request(); return view(); }
    if (path.endsWith("/releases/latest")) return JSON.stringify({ tag_name: this.latest });
    if (path.includes("/tags?")) return JSON.stringify([{ name: this.tag }]);
    throw new Error(`gh ${args.join(" ")}: not a call this release answers`);
  }

  private remove(asset: FakeAsset): void { this.assets.delete(asset.name); this.deleted.push(asset); }

  private download(cwd: string, args: string[]): string {
    this.request();
    const option = (name: string) => args[args.indexOf(name) + 1]!;
    const pattern = new Bun.Glob(option("--pattern"));
    const found = [...this.assets.values()].filter((asset) => asset.state === "uploaded" && pattern.match(asset.name));
    if (found.length === 0) throw new Refused("no assets match the file pattern");
    if (args.includes("--dir")) for (const asset of found) writeFileSync(resolve(cwd, option("--dir"), asset.name), asset.bytes);
    else if (option("--output") === "-") return found[0]!.bytes;
    else writeFileSync(resolve(cwd, option("--output")), found[0]!.bytes);
    return "";
  }

  private upload(cwd: string, args: string[]): string {
    const clobber = args.includes("--clobber");
    const files = args.slice(3).filter((arg) => arg !== "--clobber").map((file) => ({ name: file.split("/").at(-1)!, bytes: readFileSync(resolve(cwd, file), "utf8") }));
    this.request();
    const there = files.filter(({ name }) => this.assets.has(name)).map(({ name }) => name);
    if (there.length > 0 && !clobber) throw new Refused(`asset under the same name already exists: [${there.join(" ")}]`);
    for (const { name, bytes } of files) {
      if (there.includes(name)) {
        this.request();
        const asset = this.assets.get(name);
        if (asset) this.remove(asset);
      }
      try {
        this.request();
      } catch (error) {
        if (!this.assets.has(name)) this.put(name, "", { state: "starter", digest: null });
        throw error;
      }
      if (this.assets.has(name)) throw new Refused("HTTP 422: Validation Failed\nReleaseAsset.name already exists");
      this.put(name, bytes);
    }
    return "";
  }
}
