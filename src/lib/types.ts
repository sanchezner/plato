export type EntryKind = "user" | "agent" | "system" | "error";

export interface Entry {
  id: number;
  kind: EntryKind;
  content: string;
}

export interface Snapshot {
  title: string;
  entries: Entry[];
  history: string[];
  fullscreen: boolean;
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
}
