import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  heldOpenPlatform,
  ntStatusToErrnoCode,
  openHeldDirectory,
  parseDarwinStatfs,
  parseLinuxFdinfoMountId,
  parseWindowsFileNamesInfo,
  readWindowsHandle,
  statWindowsEntry,
  windowsMountIdForPath,
} from "./held-open.ts";

describe("held-open platform primitives", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("identifies supported platforms", () => {
    expect(heldOpenPlatform("linux")).toBe(true);
    expect(heldOpenPlatform("darwin")).toBe(true);
    expect(heldOpenPlatform("win32")).toBe(true);
    expect(heldOpenPlatform("freebsd")).toBe(false);
  });

  it("parses Linux /proc/self/fdinfo mnt_id", () => {
    expect(parseLinuxFdinfoMountId("pos:\t0\nflags:\t02100000\nmnt_id:\t42\nino:\t12345\n")).toBe("42");
    expect(parseLinuxFdinfoMountId("pos:\t0\nflags:\t0\n")).toBeNull();
  });

  it("parses Darwin struct statfs f_fsid and f_mntonname", () => {
    const buf = Buffer.alloc(2168);
    buf.writeInt32LE(16777220, 48);
    buf.writeInt32LE(99, 52);
    buf.write("/System/Volumes/Data\0", 88, "utf8");
    expect(parseDarwinStatfs(buf)).toBe("16777220:99:/System/Volumes/Data");
    expect(parseDarwinStatfs(Buffer.alloc(100))).toBeNull();
    const emptyMount = Buffer.alloc(2168);
    emptyMount.writeInt32LE(1, 48);
    expect(parseDarwinStatfs(emptyMount)).toBeNull();
  });

  it("parses Windows FILE_NAMES_INFORMATION records and skips dot entries", () => {
    const record = (name: string, hasNext: boolean) => {
      const encoded = Buffer.from(name, "utf16le");
      const rawLen = 12 + encoded.byteLength;
      const paddedLen = Math.ceil(rawLen / 8) * 8;
      const chunk = Buffer.alloc(paddedLen);
      chunk.writeUInt32LE(hasNext ? paddedLen : 0, 0);
      chunk.writeUInt32LE(0, 4);
      chunk.writeUInt32LE(encoded.byteLength, 8);
      encoded.copy(chunk, 12);
      return chunk;
    };
    const combined = Buffer.concat([
      record(".", true),
      record("..", true),
      record("alpha.txt", true),
      record("sub", false),
    ]);
    expect(parseWindowsFileNamesInfo(combined, combined.byteLength)).toEqual(["alpha.txt", "sub"]);
  });

  it("returns 0 on Windows ERROR_HANDLE_EOF (38) and throws on other ReadFile errors", () => {
    const buf = Buffer.alloc(16);
    const eof = readWindowsHandle(
      {
        ReadFile: () => 0,
        GetLastError: () => 38,
      },
      10n,
      buf,
      0,
      16,
      0,
    );
    expect(eof).toBe(0);

    expect(() =>
      readWindowsHandle(
        {
          ReadFile: () => 0,
          GetLastError: () => 5,
        },
        10n,
        buf,
        0,
        16,
        0,
      ),
    ).toThrow("ReadFile failed");
  });

  it("handles Windows metadata-only statWindowsEntry for regular, directory, missing, and reparse entries", () => {
    const closed: bigint[] = [];
    const regular = statWindowsEntry(
      {
        openEntry: () => ({ status: 0, handle: 42n }),
        readInfo: () => ({ attributes: 0x20, device: "1234", links: 1, identity: "1234:99", size: 7, mtimeMs: 1000, mtimeNs: 1000000000n }),
        fileType: () => 1,
        close: (h) => closed.push(h),
      },
      1n,
      "notes.txt",
    );
    expect(regular).toMatchObject({ identity: "1234:99", device: "1234", links: 1, file: true, directory: false, size: 7 });
    expect(closed).toEqual([42n]);

    const reparse = statWindowsEntry(
      {
        openEntry: () => ({ status: 0, handle: 43n }),
        readInfo: () => ({ attributes: 0x410, device: "1234", links: 1, identity: "1234:100", size: 0 }),
        fileType: () => 1,
        close: (h) => closed.push(h),
      },
      1n,
      "junction",
    );
    expect(reparse).toMatchObject({ file: false, directory: false });

    const missing = statWindowsEntry(
      {
        openEntry: () => ({ status: 0xc000_0034 | 0, handle: 0n }),
        readInfo: () => { throw new Error("unreachable"); },
        fileType: () => 1,
        close: () => {},
      },
      1n,
      "absent.txt",
    );
    expect(missing).toBeNull();
  });

  it("resolves normalized Windows mountId via GetVolumePathNameW and fails closed on failure", () => {
    const ok = windowsMountIdForPath(
      {
        GetVolumePathNameW: (_input, out) => {
          Buffer.from("\\\\?\\C:\\\0", "utf16le").copy(out);
          return 1;
        },
      },
      "777",
      "C:\\Users\\dev\\project\\file.txt",
    );
    expect(ok).toBe("777:c:\\");

    expect(
      windowsMountIdForPath(
        { GetVolumePathNameW: () => 0 },
        "777",
        "C:\\Users\\dev\\project\\file.txt",
      ),
    ).toBeNull();
    expect(windowsMountIdForPath({ GetVolumePathNameW: () => 1 }, "777", null)).toBeNull();
  });

  it("opens, stats, lists, and reads directly from a held directory without following symlinks", () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-held-open-"));
    temps.push(dir);
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "hello.txt"), "world");
    if (process.platform !== "win32") {
      symlinkSync(join(dir, "hello.txt"), join(dir, "sym.txt"));
    }

    const held = openHeldDirectory(dir);
    try {
      const st = held.stat();
      expect(st.directory).toBe(true);
      expect(st.file).toBe(false);
      expect(st.mountId).not.toBeNull();
      expect(held.listEntries().sort()).toEqual(
        process.platform === "win32" ? ["hello.txt", "sub"] : ["hello.txt", "sub", "sym.txt"],
      );
      expect(held.statEntry("hello.txt")).toMatchObject({ file: true, directory: false, size: 5, links: 1 });
      expect(held.statEntry("sub")).toMatchObject({ file: false, directory: true });
      expect(held.statEntry("missing.txt")).toBeNull();
      if (process.platform !== "win32") {
        expect(held.statEntry("sym.txt")).toMatchObject({ file: false, directory: false });
        expect(() => held.open("sym.txt", "file")).toThrow();
      }
      const file = held.open("hello.txt", "file");
      try {
        const buf = Buffer.alloc(16);
        const got = file.read(buf, 0, 16, 0);
        expect(buf.subarray(0, got).toString("utf8")).toBe("world");
      } finally {
        file.close();
      }
      // Opening an ordinary directory as a file throws EISDIR on Windows (FILE_NON_DIRECTORY_FILE)
      // and opens a directory fd (stat().directory === true) on POSIX so callers treat both as a miss.
      if (process.platform === "win32") {
        let dirErr: NodeJS.ErrnoException | undefined;
        try {
          held.open("sub", "file");
        } catch (error) {
          dirErr = error as NodeJS.ErrnoException;
        }
        expect(dirErr?.code).toBe("EISDIR");
      } else {
        const subAsFile = held.open("sub", "file");
        try {
          expect(subAsFile.stat().directory).toBe(true);
          expect(subAsFile.stat().file).toBe(false);
        } finally {
          subAsFile.close();
        }
      }
    } finally {
      held.close();
    }
  });

  it("maps Windows NtCreateFile NTSTATUS codes to POSIX errno codes", () => {
    expect(ntStatusToErrnoCode(0xc00000ba)).toBe("EISDIR");
    expect(ntStatusToErrnoCode(0xc0000034)).toBe("ENOENT");
    expect(ntStatusToErrnoCode(0xc000003a)).toBe("ENOENT");
    expect(ntStatusToErrnoCode(0xc0000103)).toBe("ENOTDIR");
    expect(ntStatusToErrnoCode(0x8000002d)).toBe("ELOOP");
    expect(ntStatusToErrnoCode(0xc0000275)).toBe("ELOOP");
    expect(ntStatusToErrnoCode(0xc0000022)).toBe("EACCES");
    expect(ntStatusToErrnoCode(0)).toBeUndefined();
  });
});
