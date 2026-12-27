import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement, useRef } from "react";
import * as clipboard from "../../../../next/bridge/lib/clipboard.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useKeyBarInput } from "./useKeyBarInput.ts";
import type { HerdrSocket } from "./ws.ts";
import type { Translate } from "./i18n.ts";

describe("useKeyBarInput direct-mode paste", () => {
  let page: Page;
  const spies: { mockRestore(): void }[] = [];

  beforeEach(() => { page = openPage(); });
  afterEach(async () => {
    while (spies.length > 0) spies.pop()!.mockRestore();
    await page.close();
  });

  async function mountDirect() {
    let pasteFromBar!: () => void;
    const attached: File[][] = [];
    const pasted: string[] = [];
    const notes: string[] = [];
    const errors: (string | null)[] = [];
    const fakeSocket = { connected: true, inputLease: () => "lease-1" } as unknown as HerdrSocket;

    function Probe() {
      const socketRef = useRef<HerdrSocket | null>(fakeSocket);
      const paneRef = useRef<string | null>("p1");
      const stackRef = useRef<HTMLDivElement | null>(null);
      const lineRef = useRef(null);
      const activeRef = useRef(true);
      const presentedRef = useRef(true);
      const secretRef = useRef<string | null>(null);
      const observeRef = useRef(false);
      const heldRef = useRef(false);
      const endedRef = useRef(false);
      const releasedRef = useRef(false);
      const inputLineRef = useRef(false);
      const selectionSheetGeneration = useRef(0);
      const attachFilesRef = useRef<(files: File[], still: () => boolean) => void>((files) => { attached.push(files); });
      const gridPasteRef = useRef<(text: string) => boolean>((text) => { pasted.push(text); return true; });
      const result = useKeyBarInput({
        machineId: "local",
        settings: { keyBarItems: [], keyBarCustomStyle: "full" },
        updateSettings: () => {},
        coarse: true,
        directTyping: true,
        secretActive: false,
        t: ((s: string) => s) as Translate,
        socketRef, paneRef, stackRef, lineRef, activeRef, presentedRef, secretRef, observeRef, heldRef, endedRef,
        releasedRef, inputLineRef, selectionSheetGeneration, attachFilesRef, gridPasteRef,
        noteClipboard: (note) => { notes.push(note); },
        setInputError: (err) => { errors.push(err); },
        commitComposing: () => {},
        sendTerminalLine: () => false,
        insertTerminalText: () => false,
        toggleDirect: () => {},
      });
      pasteFromBar = result.pasteFromBar;
      return null;
    }

    await page.render(createElement(Probe));
    return { pasteFromBar, attached, pasted, notes, errors };
  }

  it("uploads a clipboard image in direct mode when clipboard.read() yields an image", async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    spies.push(spyOn(clipboard, "canReadClipboardFiles").mockReturnValue(true));
    spies.push(spyOn(clipboard, "canReadClipboardText").mockReturnValue(true));
    spies.push(spyOn(clipboard, "readClipboardContent").mockResolvedValue({ image: png }));

    const { pasteFromBar, attached, pasted, errors } = await mountDirect();
    await act(async () => {
      pasteFromBar();
      await Promise.resolve();
    });
    expect(pasted).toEqual([]);
    expect(errors).toEqual([]);
    expect(attached).toHaveLength(1);
    expect(attached[0]![0]!.type).toBe("image/png");
    expect(attached[0]![0]!.name).toMatch(/^ovis-paste-\d+\.png$/);
  });

  it("pastes clipboard text straight into the grid in direct mode", async () => {
    spies.push(spyOn(clipboard, "canReadClipboardFiles").mockReturnValue(true));
    spies.push(spyOn(clipboard, "canReadClipboardText").mockReturnValue(true));
    spies.push(spyOn(clipboard, "readClipboardContent").mockResolvedValue({ text: "echo hi" }));

    const { pasteFromBar, attached, pasted, errors } = await mountDirect();
    await act(async () => {
      pasteFromBar();
      await Promise.resolve();
    });
    expect(attached).toEqual([]);
    expect(errors).toEqual([]);
    expect(pasted).toEqual(["echo hi"]);
  });

  it("falls back to text-only clipboard read when clipboard.read() is unavailable", async () => {
    const readSpy = spyOn(clipboard, "readClipboardContent").mockResolvedValue({ text: "fallback" });
    spies.push(spyOn(clipboard, "canReadClipboardFiles").mockReturnValue(false));
    spies.push(spyOn(clipboard, "canReadClipboardText").mockReturnValue(true));
    spies.push(readSpy);

    const { pasteFromBar, pasted } = await mountDirect();
    await act(async () => {
      pasteFromBar();
      await Promise.resolve();
    });
    expect(readSpy).toHaveBeenCalledWith(false);
    expect(pasted).toEqual(["fallback"]);
  });
});
