import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Backend, Entry, EntryKind, Snapshot, Unlisten } from "./types";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const tauriBackend: Backend = {
  snapshot: () => invoke<Snapshot>("snapshot"),
  submitInput: (text) => invoke<void>("submit_input", { text }),
  clearView: () => invoke<void>("clear_view"),
  hideWindow: () => invoke<void>("hide_window"),
  ready: (stage, renderMs) => invoke<void>("frontend_ready", { stage, renderMs }),
  focused: () => invoke<void>("frontend_focused"),

  async onEntryAdded(callback) {
    const unlisten = await listen<Entry>("entry-added", (event) => callback(event.payload));
    return unlisten;
  },
  async onHistoryUpdated(callback) {
    const unlisten = await listen<string[]>("history-updated", (event) => callback(event.payload));
    return unlisten;
  },
  async onViewCleared(callback) {
    const unlisten = await listen("view-cleared", () => callback());
    return unlisten;
  },
  async onWindowState(callback) {
    const unlisten = await listen<boolean>("window-state", (event) => callback(event.payload));
    return unlisten;
  },
};

// Browser-only stand-in used by the Playwright checks. It exists so the screen
// layer can be exercised in WebKit without launching the Tauri shell. In the
// app, isTauri() is always true.
function createBrowserBackend(): Backend {
  const params = new URLSearchParams(window.location.search);
  const fakeParam = params.get("fake");
  const fakeCount = fakeParam ? Math.max(0, parseInt(fakeParam, 10) || 0) : 0;

  let nextId = 1;
  let entries: Entry[] = [];
  let history: string[] = [];
  const title = params.get("title") ?? "new session";
  const entryListeners = new Set<(entry: Entry) => void>();
  const historyListeners = new Set<(history: string[]) => void>();
  const clearListeners = new Set<() => void>();
  const windowListeners = new Set<(fullscreen: boolean) => void>();

  const kinds: EntryKind[] = ["user", "agent", "system", "error"];
  for (let i = 0; i < fakeCount; i++) {
    const kind = kinds[i % kinds.length];
    let content: string;
    if (i % 37 === 5) {
      content = `line ${i} one\nline ${i} two\nline ${i} three`;
    } else if (i % 53 === 9) {
      content = `long wrapped line ${i} ${"the quick brown fox jumps over the lazy dog ".repeat(4)}`;
    } else if (kind === "user") {
      content = `user line ${i}`;
    } else if (kind === "agent") {
      content = `agent reply ${i} · something short`;
    } else if (kind === "system") {
      content = `system note ${i}`;
    } else {
      content = `error line ${i}`;
    }
    entries.push({ id: nextId++, kind, content });
  }

  const emitEntry = (entry: Entry) => {
    entries = [...entries, entry];
    entryListeners.forEach((listener) => listener(entry));
  };

  const mock = {
    pushEntry(kind: EntryKind, content: string) {
      const entry = { id: nextId++, kind, content };
      emitEntry(entry);
      return entry;
    },
    setFullscreen(value: boolean) {
      windowListeners.forEach((listener) => listener(value));
    },
    getEntries() {
      return entries;
    },
  };
  (window as unknown as { __platoMock?: typeof mock }).__platoMock = mock;

  return {
    async snapshot(): Promise<Snapshot> {
      return { title, entries: [...entries], history: [...history], fullscreen: false };
    },
    async submitInput(text: string) {
      emitEntry({ id: nextId++, kind: "user", content: text });
      history = [...history, text];
      historyListeners.forEach((listener) => listener([...history]));
    },
    async clearView() {
      entries = [];
      clearListeners.forEach((listener) => listener());
    },
    async hideWindow() {
      window.dispatchEvent(new CustomEvent("plato-mock-hide"));
    },
    async ready(_stage: string, _renderMs: number) {},
    async focused() {},
    async onEntryAdded(callback) {
      entryListeners.add(callback);
      return () => entryListeners.delete(callback);
    },
    async onHistoryUpdated(callback) {
      historyListeners.add(callback);
      return () => historyListeners.delete(callback);
    },
    async onViewCleared(callback) {
      clearListeners.add(callback);
      return () => clearListeners.delete(callback);
    },
    async onWindowState(callback) {
      windowListeners.add(callback);
      return () => windowListeners.delete(callback);
    },
  };
}

let backend: Backend | null = null;

export function getBackend(): Backend {
  if (!backend) {
    backend = isTauri() ? tauriBackend : createBrowserBackend();
  }
  return backend;
}

export type { Unlisten };
