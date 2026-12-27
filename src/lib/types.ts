export type EntryKind = "user" | "agent" | "system" | "error";

export interface Entry {
  id: number;
  kind: EntryKind;
  content: string;
  status?: string;
}

export interface CommandInfo {
  name: string;
  arguments: string;
  help: string;
  canRunDuringResponse: boolean;
  completes: string | null;
}

export interface SessionSummary {
  id: number;
  title: string;
  goal: string;
  phase: string;
  createdAt: number;
  updatedAt: number;
}

export interface SessionSwitched {
  sessionId: number;
  title: string;
  entries: Entry[];
}

export interface Snapshot {
  title: string;
  entries: Entry[];
  history: string[];
  fullscreen: boolean;
  sessionId: number;
  sessions: SessionSummary[];
  commands: CommandInfo[];
}

export type Unlisten = () => void;

export interface Backend {
  snapshot(): Promise<Snapshot>;
  submitInput(text: string): Promise<void>;
  clearView(): Promise<void>;
  hideWindow(): Promise<void>;
  ready(stage: string, renderMs: number): Promise<void>;
  focused(): Promise<void>;
  onEntryAdded(callback: (entry: Entry) => void): Promise<Unlisten>;
  onHistoryUpdated(callback: (history: string[]) => void): Promise<Unlisten>;
  onViewCleared(callback: () => void): Promise<Unlisten>;
  onWindowState(callback: (fullscreen: boolean) => void): Promise<Unlisten>;
  onSessionsUpdated(callback: (sessions: SessionSummary[]) => void): Promise<Unlisten>;
  onSessionSwitched(callback: (payload: SessionSwitched) => void): Promise<Unlisten>;
}
