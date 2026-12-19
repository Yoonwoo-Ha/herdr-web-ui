import { describe, expect, it } from "bun:test";
import { hasFapQueryParam, readFapLink, stripFapParams, writeFapParams } from "./fapSurface.ts";

describe("fapSurface query parsing", () => {
  it("restores a workspace task panel without carrying an old thread selector", () => {
    const search = writeFapParams("?pane=p1&fap_thread=old&foo=other", { tasks: true });
    expect(readFapLink(search)).toEqual({ tasks: true });
    expect(stripFapParams(search)).toBe("?pane=p1&foo=other");
    expect(readFapLink("?fap=tasks&fap_thread=review")).toEqual({ threadId: "review" });
    expect(readFapLink("?fap=not-tasks")).toBeNull();
  });
  it("matches exact FAP query parameter names and ignores substrings like ?file=/work/fap.txt", () => {
    expect(hasFapQueryParam("")).toBe(false);
    expect(hasFapQueryParam("?")).toBe(false);
    expect(hasFapQueryParam("?file=/work/fap.txt")).toBe(false);
    expect(hasFapQueryParam("?pane=p1&file=/work/fap_thread.md")).toBe(false);
    expect(hasFapQueryParam("?fap_other=1")).toBe(false);
    expect(hasFapQueryParam("?myfap=1")).toBe(false);
    // a `?` inside a value starts no key
    expect(hasFapQueryParam("?file=/work/readme?fap=1")).toBe(false);
    expect(hasFapQueryParam("?file=/a?fap_thread=x&pane=p1")).toBe(false);

    expect(hasFapQueryParam("?fap=1")).toBe(true);
    expect(hasFapQueryParam("?pane=p1&fap=true")).toBe(true);
    expect(hasFapQueryParam("?fap_thread=thr-1")).toBe(true);
    expect(hasFapQueryParam("?pane=p1&fap_harness=claude")).toBe(true);
    expect(hasFapQueryParam("?fap_cwd=/work/demo")).toBe(true);

    const OriginalURLSearchParams = globalThis.URLSearchParams;
    let searchParamsConstructed = 0;
    const TrackingURLSearchParams = new Proxy(OriginalURLSearchParams, {
      construct(target, args, newTarget) {
        searchParamsConstructed += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    globalThis.URLSearchParams = TrackingURLSearchParams;
    try {
      expect(readFapLink("?file=/work/fap.txt")).toBeNull();
      expect(stripFapParams("?file=/work/fap.txt")).toBe("?file=/work/fap.txt");
      expect(searchParamsConstructed).toBe(0);
    } finally {
      globalThis.URLSearchParams = OriginalURLSearchParams;
    }
  });

  it("enforces deepLink field limits on fap_cwd, fap_harness, and fap_thread", () => {
    // Oversized fap_cwd is capped to 1024 chars (FIELD_MAX.cwd).
    const longCwd = `/${"a".repeat(1200)}`;
    expect(readFapLink(`?fap=1&fap_cwd=${encodeURIComponent(longCwd)}`)?.cwd).toBe(longCwd.slice(0, 1024));

    // UNC network shares are rejected, while WSL's own shares are allowed.
    for (const share of ["//host/share/repo", "\\\\host\\share\\repo", "/\\host/share", "//wsl$.evil/share"]) {
      expect(readFapLink(`?fap=1&fap_cwd=${encodeURIComponent(share)}`)?.cwd, share).toBeUndefined();
    }
    for (const wsl of ["//wsl$/Ubuntu/home/me", "\\\\wsl.localhost\\Ubuntu\\home\\me"]) {
      expect(readFapLink(`?fap=1&fap_cwd=${encodeURIComponent(wsl)}`)?.cwd, wsl).toBe(wsl);
    }

    // Invalid fap_harness strings outside AGENT_KIND are dropped.
    for (const badHarness of ["rm -rf /", "UPPER", "-bad", "a".repeat(41), "claude/evil"]) {
      expect(readFapLink(`?fap=1&fap_harness=${encodeURIComponent(badHarness)}`)?.harness, badHarness).toBeUndefined();
    }
    expect(readFapLink("?fap=1&fap_harness=claude-code_2.1")?.harness).toBe("claude-code_2.1");

    // Oversized or control-char/whitespace fap_thread values are rejected.
    expect(readFapLink(`?fap_thread=${"t".repeat(129)}`)).toBeNull();
    expect(readFapLink("?fap_thread=bad%00id")).toBeNull();
    expect(readFapLink("?fap_thread=bad%20id")).toBeNull();
    expect(readFapLink(`?fap=1&fap_thread=${"t".repeat(129)}`)).toEqual({});
    expect(readFapLink(`?fap_thread=${"t".repeat(128)}`)).toEqual({ threadId: "t".repeat(128) });

    // writeFapParams round-trips valid fields cleanly and skips invalid ones.
    const written = writeFapParams("?pane=p1", {
      threadId: "thr-1",
      harness: "codex",
      cwd: "/work/demo",
    });
    expect(readFapLink(written)).toEqual({
      threadId: "thr-1",
      harness: "codex",
      cwd: "/work/demo",
    });
  });
});
