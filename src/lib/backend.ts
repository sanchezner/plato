import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Backend,
  CommandInfo,
  Entry,
  EntryKind,
  SessionSummary,
  SessionSwitched,
  Snapshot,
  Unlisten,
} from "./types";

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
  async onSessionsUpdated(callback) {
    const unlisten = await listen<SessionSummary[]>("sessions-updated", (event) =>
      callback(event.payload),
    );
    return unlisten;
  },
  async onSessionSwitched(callback) {
    const unlisten = await listen<SessionSwitched>("session-switched", (event) =>
      callback(event.payload),
    );
    return unlisten;
  },
};

const COMMANDS: CommandInfo[] = [
  {
    name: "/help",
    arguments: "",
    help: "List commands",
    canRunDuringResponse: true,
    completes: null,
  },
  {
    name: "/new",
    arguments: "[title]",
    help: "Start a new session",
    canRunDuringResponse: false,
    completes: null,
  },
  {
    name: "/resume",
    arguments: "<session>",
    help: "Switch to an existing session",
    canRunDuringResponse: false,
    completes: "session-titles",
  },
  {
    name: "/sessions",
    arguments: "",
    help: "List sessions",
    canRunDuringResponse: true,
    completes: null,
  },
  {
    name: "/search",
    arguments: "<text>",
    help: "Search past sessions",
    canRunDuringResponse: true,
    completes: null,
  },
  {
    name: "/clear",
    arguments: "",
    help: "Clear the view, keep the data",
    canRunDuringResponse: false,
    completes: null,
  },
];

interface StoredEntry extends Entry {
  sessionId: number;
  order: number;
}

// Browser-only stand-in used by the Playwright checks. It exists so the screen
// layer can be exercised in WebKit without launching the Tauri shell. In the
// app, isTauri() is always true.
function createBrowserBackend(): Backend {
  const params = new URLSearchParams(window.location.search);
  const fakeParam = params.get("fake");
  const fakeCount = fakeParam ? Math.max(0, parseInt(fakeParam, 10) || 0) : 0;
  const initialTitle = params.get("title") ?? "new session";

  let nextId = 1;
  let nextSessionId = 2;
  const now0 = Date.now();

  interface MockSession extends SessionSummary {
    order: number;
  }
  let sessions: MockSession[] = [
    {
      id: 1,
      title: initialTitle,
      goal: "",
      phase: "idle",
      createdAt: now0,
      updatedAt: now0,
      order: 0,
    },
  ];
  let currentSessionId = 1;
  let allEntries: StoredEntry[] = [];
  let visible: Entry[] = [];
  let history: string[] = [];

  const entryListeners = new Set<(entry: Entry) => void>();
  const historyListeners = new Set<(history: string[]) => void>();
  const clearListeners = new Set<() => void>();
  const windowListeners = new Set<(fullscreen: boolean) => void>();
  const sessionsListeners = new Set<(sessions: SessionSummary[]) => void>();
  const switchedListeners = new Set<(payload: SessionSwitched) => void>();

  const summary = (session: MockSession): SessionSummary => ({
    id: session.id,
    title: session.title,
    goal: session.goal,
    phase: session.phase,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  });

  const sessionList = () =>
    [...sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id)
      .map(summary);

  const currentSession = () => sessions.find((session) => session.id === currentSessionId)!;

  const emitEntry = (kind: EntryKind, content: string) => {
    const session = currentSession();
    const order = allEntries.filter((entry) => entry.sessionId === currentSessionId).length;
    const stored: StoredEntry = {
      id: nextId++,
      kind,
      content,
      status: "final",
      sessionId: currentSessionId,
      order,
    };
    session.updatedAt = Date.now();
    allEntries.push(stored);
    const visibleEntry: Entry = {
      id: stored.id,
      kind: stored.kind,
      content: stored.content,
      status: stored.status,
    };
    visible = [...visible, visibleEntry];
    entryListeners.forEach((listener) => listener(visibleEntry));
    return visibleEntry;
  };

  const emitSessions = () => {
    const list = sessionList();
    sessionsListeners.forEach((listener) => listener(list));
  };

  const switchSession = (id: number) => {
    const session = sessions.find((item) => item.id === id);
    if (!session) return false;
    session.updatedAt = Date.now();
    currentSessionId = id;
    const loaded = allEntries
      .filter((entry) => entry.sessionId === id)
      .sort((a, b) => a.order - b.order)
      .map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        content: entry.content,
        status: entry.status,
      }));
    visible = loaded;
    emitSessions();
    switchedListeners.forEach((listener) =>
      listener({ sessionId: id, title: session.title, entries: loaded }),
    );
    return true;
  };

  const createSession = (title: string) => {
    const now = Date.now();
    const session: MockSession = {
      id: nextSessionId++,
      title: title.trim() || "new session",
      goal: "",
      phase: "idle",
      createdAt: now,
      updatedAt: now,
      order: 0,
    };
    sessions.push(session);
    currentSessionId = session.id;
    visible = [];
    emitSessions();
    switchedListeners.forEach((listener) =>
      listener({ sessionId: session.id, title: session.title, entries: [] }),
    );
  };

  const resolveSession = (query: string): number | null => {
    const q = query.trim();
    if (!q) return null;
    const asNumber = Number.parseInt(q, 10);
    if (String(asNumber) === q) {
      const found = sessions.find((session) => session.id === asNumber);
      if (found) return found.id;
    }
    const lower = q.toLowerCase();
    const exact = sessions.find((session) => session.title.toLowerCase() === lower);
    if (exact) return exact.id;
    const matches = sessions.filter((session) => session.title.toLowerCase().startsWith(lower));
    return matches.length === 1 ? matches[0].id : null;
  };

  const pushEntry = (kind: EntryKind, content: string) => emitEntry(kind, content);

  const runCommand = (name: string, args: string) => {
    switch (name) {
      case "/help": {
        for (const command of COMMANDS) {
          const label = command.arguments
            ? `${command.name} ${command.arguments}`
            : command.name;
          pushEntry("system", `${label.padEnd(24)} ${command.help}`);
        }
        return;
      }
      case "/new":
        createSession(args);
        return;
      case "/resume": {
        const query = args.trim();
        if (!query) {
          pushEntry("error", "usage: /resume <session> (see /sessions)");
          return;
        }
        const id = resolveSession(query);
        if (id === null) {
          pushEntry("error", `no session: ${query}`);
        } else {
          switchSession(id);
        }
        return;
      }
      case "/sessions": {
        for (const session of sessionList()) {
          const marker = session.id === currentSessionId ? "*" : " ";
          pushEntry("system", `${marker} #${session.id} ${session.title}`);
        }
        return;
      }
      case "/search": {
        const query = args.trim();
        if (!query) {
          pushEntry("error", "usage: /search <text>");
          return;
        }
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        const hits = allEntries
          .filter((entry) => {
            if (entry.content.startsWith("/")) return false;
            const lower = entry.content.toLowerCase();
            return terms.every((term) => lower.includes(term));
          })
          .sort((a, b) => b.id - a.id)
          .slice(0, 100);
        if (hits.length === 0) {
          pushEntry("system", `no matches for: ${query}`);
          return;
        }
        for (const hit of hits) {
          const title = sessions.find((session) => session.id === hit.sessionId)?.title ?? "";
          pushEntry("system", `[${title}] ${hit.content.replace(/\n/g, " ")}`);
        }
        return;
      }
      case "/clear":
        visible = [];
        clearListeners.forEach((listener) => listener());
        return;
      default:
        pushEntry("error", `unknown command: ${name} (try /help)`);
    }
  };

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
    emitEntry(kind, content);
  }
  // Fake seeding should not leave visible event listeners involved; state is set.
  entryListeners.clear();

  const mock = {
    pushEntry(kind: EntryKind, content: string) {
      return emitEntry(kind, content);
    },
    setFullscreen(value: boolean) {
      windowListeners.forEach((listener) => listener(value));
    },
    getEntries() {
      return visible;
    },
  };
  (window as unknown as { __platoMock?: typeof mock }).__platoMock = mock;

  return {
    async snapshot(): Promise<Snapshot> {
      return {
        title: currentSession().title,
        entries: [...visible],
        history: [...history],
        fullscreen: false,
        sessionId: currentSessionId,
        sessions: sessionList(),
        commands: COMMANDS.map((command) => ({ ...command })),
      };
    },
    async submitInput(text: string) {
      const trimmed = text.trim();
      const stored: StoredEntry = {
        id: nextId++,
        kind: "user",
        content: text,
        status: "final",
        sessionId: currentSessionId,
        order: allEntries.filter((entry) => entry.sessionId === currentSessionId).length,
      };
      currentSession().updatedAt = Date.now();
      allEntries.push(stored);
      const entry: Entry = {
        id: stored.id,
        kind: stored.kind,
        content: stored.content,
        status: stored.status,
      };
      visible = [...visible, entry];
      entryListeners.forEach((listener) => listener(entry));

      if (history[history.length - 1] !== text) history = [...history, text];
      historyListeners.forEach((listener) => listener([...history]));

      if (trimmed.startsWith("/")) {
        const space = trimmed.search(/\s/);
        const name = space >= 0 ? trimmed.slice(0, space) : trimmed;
        const args = space >= 0 ? trimmed.slice(space).trim() : "";
        runCommand(name, args);
      }
    },
    async clearView() {
      visible = [];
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
    async onSessionsUpdated(callback) {
      sessionsListeners.add(callback);
      return () => sessionsListeners.delete(callback);
    },
    async onSessionSwitched(callback) {
      switchedListeners.add(callback);
      return () => switchedListeners.delete(callback);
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
