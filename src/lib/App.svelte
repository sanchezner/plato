<script lang="ts">
  import { onMount } from "svelte";
  import Header from "./Header.svelte";
  import Terminal from "./Terminal.svelte";
  import { getBackend } from "./backend";
  import type { Entry, Unlisten } from "./types";

  const backend = getBackend();

  let title = $state("new session");
  let entries = $state<Entry[]>([]);
  let history = $state<string[]>([]);
  let fullscreen = $state(false);
  let localId = -1;
  const seen = new Set<number>();

  function appendEntry(entry: Entry) {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    entries = [...entries, entry];
  }

  function appendLocalError(message: string) {
    entries = [...entries, { id: localId--, kind: "error", content: message }];
  }

  async function onSubmit(text: string) {
    try {
      await backend.submitInput(text);
    } catch (error) {
      appendLocalError(`send failed: ${String(error)}`);
    }
  }

  async function onClear() {
    try {
      await backend.clearView();
    } catch (error) {
      appendLocalError(`clear failed: ${String(error)}`);
    }
  }

  async function onHide() {
    try {
      await backend.hideWindow();
    } catch {
      // The window may already be hidden by the native close handler.
    }
  }

  function onPromptReady() {
    backend.ready("focus", performance.now()).catch(() => {});
  }

  onMount(() => {
    let disposed = false;
    const unlistens: Unlisten[] = [];

    const onWindowFocus = () => {
      backend.focused().catch(() => {});
    };
    window.addEventListener("focus", onWindowFocus);

    const readyFrame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!disposed) backend.ready("paint", performance.now()).catch(() => {});
      });
    });

    (async () => {
      try {
        const listeners = await Promise.all([
          backend.onEntryAdded(appendEntry),
          backend.onHistoryUpdated((next) => {
            history = next;
          }),
          backend.onViewCleared(() => {
            entries = [];
          }),
          backend.onWindowState((value) => {
            fullscreen = value;
          }),
        ]);
        if (disposed) {
          listeners.forEach((unlisten) => unlisten());
          return;
        }
        unlistens.push(...listeners);

        const snapshot = await backend.snapshot();
        if (disposed) return;

        title = snapshot.title;
        fullscreen = snapshot.fullscreen;
        history = snapshot.history;

        const snapshotIds = new Set(snapshot.entries.map((entry) => entry.id));
        const extras = entries.filter((entry) => !snapshotIds.has(entry.id));
        for (const entry of snapshot.entries) seen.add(entry.id);
        entries = [...snapshot.entries, ...extras].sort((a, b) => a.id - b.id);
      } catch (error) {
        if (!disposed) appendLocalError(`startup failed: ${String(error)}`);
      }
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(readyFrame);
      window.removeEventListener("focus", onWindowFocus);
      unlistens.forEach((unlisten) => unlisten());
    };
  });
</script>

<div class={fullscreen ? "app fullscreen" : "app"}>
  <Header {title} {fullscreen} />
  <Terminal {entries} {history} {onSubmit} {onClear} {onHide} {onPromptReady} />
</div>
