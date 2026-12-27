<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import type { CommandInfo, Entry, SessionSummary } from "./types";

  const LINE_HEIGHT = 20;
  const ENTRY_GAP = 6;
  const BOTTOM_PAD = 12;
  const OVERSCAN = 260;
  const PREFIX_COLS = 2;
  const BLINK_MS = 560;

  let {
    entries,
    history,
    sessionId,
    sessions,
    commands,
    onSubmit,
    onClear,
    onHide,
    onPromptReady,
  }: {
    entries: Entry[];
    history: string[];
    sessionId: number;
    sessions: SessionSummary[];
    commands: CommandInfo[];
    onSubmit: (text: string) => void | Promise<void>;
    onClear: () => void | Promise<void>;
    onHide: () => void | Promise<void>;
    onPromptReady?: () => void;
  } = $props();

  interface AutocompleteItem {
    value: string;
    label: string;
    description: string;
    run: string;
  }

  let scroller = $state<HTMLDivElement | null>(null);
  let innerEl = $state<HTMLDivElement | null>(null);
  let promptEl = $state<HTMLDivElement | null>(null);
  let drawnEl = $state<HTMLDivElement | null>(null);
  let textEl = $state<HTMLSpanElement | null>(null);
  let textarea = $state<HTMLTextAreaElement | null>(null);
  let glyphEl = $state<HTMLSpanElement | null>(null);

  let prompt = $state("");
  let selStart = $state(0);
  let selEnd = $state(0);
  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  let atBottom = $state(true);
  let contentWidth = $state(0);
  let charWidth = $state(7.8);
  let promptHeight = $state(LINE_HEIGHT + BOTTOM_PAD);
  let measureVersion = $state(0);
  let cursorLeft = $state(0);
  let cursorTop = $state(0);
  let selectionRects = $state<Array<{ left: number; top: number; width: number; height: number }>>([]);
  let windowFocused = $state(true);
  let cursorVisible = $state(true);
  let autocompleteDismissed = $state(false);
  let autocompleteIndex = $state(0);

  let historyIndex = 0;
  let historyLen = 0;
  let draft = "";
  let composing = false;
  let blinkTimer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let autocompleteKey = "";
  let lastSessionId = -1;

  const measured = new Map<number, number>();

  let hasSelection = $derived(selStart !== selEnd);

  let autocomplete = $derived.by(() => {
    if (autocompleteDismissed) return { key: "", items: [] as AutocompleteItem[] };
    const value = prompt;
    if (!value.startsWith("/") || value.includes("\n")) {
      return { key: "", items: [] as AutocompleteItem[] };
    }
    const space = value.search(/\s/);
    if (space < 0) {
      const query = value.slice(1).toLowerCase();
      const items: AutocompleteItem[] = commands
        .filter((command) => command.name.slice(1).toLowerCase().startsWith(query))
        .map((command) => ({
          value: `${command.name} `,
          label: command.arguments ? `${command.name} ${command.arguments}` : command.name,
          description: command.help,
          run: command.name,
        }));
      return { key: `cmd:${value}`, items };
    }
    const name = value.slice(0, space);
    const command = commands.find((item) => item.name === name);
    if (!command || command.completes !== "session-titles") {
      return { key: "", items: [] as AutocompleteItem[] };
    }
    const query = value.slice(space).trim().toLowerCase();
    const items: AutocompleteItem[] = [...sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id)
      .filter((session) => session.title.toLowerCase().startsWith(query))
      .map((session) => ({
        value: `${name} ${session.title}`,
        label: session.title,
        description: `session #${session.id}${session.id === sessionId ? " (current)" : ""}`,
        run: `${name} ${session.title}`,
      }));
    return { key: `arg:${value}:${sessions.map((s) => s.id).join(",")}`, items };
  });

  let autocompleteOpen = $derived(autocomplete.items.length > 0);
  let selectedIndex = $derived(
    autocompleteOpen
      ? Math.min(Math.max(0, autocompleteIndex), autocomplete.items.length - 1)
      : 0,
  );
  let autocompleteHeight = $derived(autocompleteOpen ? autocomplete.items.length * LINE_HEIGHT : 0);

  function columnsFor(width: number, ch: number, prefixed: boolean): number {
    const usable = Math.max(ch, width - (prefixed ? PREFIX_COLS * ch : 0));
    return Math.max(1, Math.floor(usable / ch));
  }

  function countLines(text: string, cols: number): number {
    let lines = 0;
    const paragraphs = text.split("\n");
    for (const paragraph of paragraphs) {
      lines += Math.max(1, Math.ceil(paragraph.length / cols));
    }
    return Math.max(1, lines);
  }

  function estimateEntryHeight(entry: Entry, width: number, ch: number): number {
    const cols = columnsFor(width, ch, entry.kind !== "agent");
    return countLines(entry.content, cols) * LINE_HEIGHT + ENTRY_GAP;
  }

  function estimatePromptHeight(value: string, width: number, ch: number): number {
    const cols = columnsFor(width, ch, true);
    return countLines(value, cols) * LINE_HEIGHT + BOTTOM_PAD;
  }

  let offsets = $derived.by(() => {
    void measureVersion;
    const n = entries.length;
    const result = new Array<number>(n + 1);
    result[0] = 0;
    for (let i = 0; i < n; i++) {
      const entry = entries[i];
      const height = measured.get(entry.id) ?? estimateEntryHeight(entry, contentWidth, charWidth);
      result[i + 1] = result[i] + height;
    }
    return result;
  });

  let totalHeight = $derived(
    offsets[entries.length] + promptHeight + autocompleteHeight,
  );

  function lowerBoundBottom(offs: number[], n: number, value: number): number {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offs[mid + 1] <= value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function firstTopAtOrAfter(offs: number[], n: number, value: number): number {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offs[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  let visibleItems = $derived.by(() => {
    const n = entries.length;
    if (n === 0) return [];
    const from = Math.max(0, scrollTop - OVERSCAN);
    const to = scrollTop + Math.max(1, viewportHeight) + OVERSCAN;
    const start = lowerBoundBottom(offsets, n, from);
    let end = firstTopAtOrAfter(offsets, n, to);
    if (end <= start) end = Math.min(n, start + 1);
    const items: Array<{ entry: Entry; index: number; top: number }> = [];
    for (let i = start; i < end; i++) {
      items.push({ entry: entries[i], index: i, top: offsets[i] });
    }
    return items;
  });

  function prefixFor(kind: Entry["kind"]): string {
    if (kind === "user") return ">";
    if (kind === "system") return "·";
    return "!";
  }

  function snapLine(y: number): number {
    return Math.round(y / LINE_HEIGHT) * LINE_HEIGHT;
  }

  const graphemeSegmenter =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;

  // The whole grapheme around a UTF-16 index: base letter plus accents, or a
  // full emoji sequence. Carets and selections move by grapheme, so cursor
  // geometry must use the whole cluster's box.
  function graphemeBounds(text: string, index: number): { start: number; end: number } {
    if (text.length === 0) return { start: 0, end: 0 };
    const clamped = Math.max(0, Math.min(index, text.length - 1));
    if (graphemeSegmenter) {
      for (const part of graphemeSegmenter.segment(text)) {
        const end = part.index + part.segment.length;
        if (clamped >= part.index && clamped < end) return { start: part.index, end };
      }
      return { start: clamped, end: clamped + 1 };
    }
    let start = clamped;
    let end = clamped + 1;
    const isMark = (code: number) => /\p{M}/u.test(String.fromCodePoint(code));
    while (start > 0) {
      const previous = text.codePointAt(start - 1)!;
      if (previous >= 0xdc00 && previous <= 0xdfff && start >= 2) {
        start -= 2;
        continue;
      }
      if (isMark(previous)) start--;
      else break;
    }
    while (end < text.length) {
      const next = text.codePointAt(end)!;
      if (isMark(next)) end += next > 0xffff ? 2 : 1;
      else break;
    }
    return { start, end };
  }

  function updateGeometry() {
    if (!drawnEl || !textEl) return;
    const drawnRect = drawnEl.getBoundingClientRect();
    const len = prompt.length;
    const start = Math.max(0, Math.min(selStart, len));
    const end = Math.max(0, Math.min(selEnd, len));
    const node = textEl.firstChild;
    const textNode = node && node.nodeType === Node.TEXT_NODE ? (node as Text) : null;

    if (end > start && textNode) {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const next: Array<{ left: number; top: number; width: number; height: number }> = [];
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0.01) continue;
        next.push({
          left: rect.left - drawnRect.left,
          top: snapLine(rect.top - drawnRect.top),
          width: rect.width,
          height: LINE_HEIGHT,
        });
      }
      selectionRects = next;
    } else if (selectionRects.length > 0) {
      selectionRects = [];
    }

    const caret = end;
    const pos = caretPosition(textNode, caret, len, drawnRect);
    cursorLeft = pos.left;
    cursorTop = pos.top;
  }

  function caretPosition(
    node: Text | null,
    index: number,
    len: number,
    drawnRect: DOMRect,
  ): { left: number; top: number } {
    if (len === 0) return { left: 0, top: 0 };
    if (node) {
      try {
        if (index < len && prompt.charCodeAt(index) !== 10) {
          const cluster = graphemeBounds(prompt, index);
          const range = document.createRange();
          range.setStart(node, cluster.start);
          range.setEnd(node, Math.min(len, cluster.end));
          const rect = range.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            return {
              left: rect.left - drawnRect.left,
              top: snapLine(rect.top - drawnRect.top),
            };
          }
        }
        if (index > 0 && prompt.charCodeAt(index - 1) !== 10) {
          const cluster = graphemeBounds(prompt, index - 1);
          const range = document.createRange();
          range.setStart(node, cluster.start);
          range.setEnd(node, Math.min(cluster.end, index));
          const rect = range.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            return {
              left: rect.right - drawnRect.left,
              top: snapLine(rect.top - drawnRect.top),
            };
          }
        }
        if (index > 0 && prompt.charCodeAt(index - 1) === 10) {
          let j = index;
          while (j > 0 && prompt.charCodeAt(j - 1) === 10) j--;
          let baseLine = 0;
          if (j > 0) {
            const cluster = graphemeBounds(prompt, j - 1);
            const range = document.createRange();
            range.setStart(node, cluster.start);
            range.setEnd(node, j);
            const rect = range.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
              baseLine = Math.round((rect.top - drawnRect.top) / LINE_HEIGHT);
            }
          }
          return { left: 0, top: (baseLine + (index - j)) * LINE_HEIGHT };
        }
        const collapsed = document.createRange();
        collapsed.setStart(node, Math.min(index, len));
        collapsed.collapse(true);
        const collapsedRect = collapsed.getBoundingClientRect();
        if (collapsedRect.height > 0 || collapsedRect.width > 0 || collapsedRect.top !== 0) {
          return {
            left: collapsedRect.left - drawnRect.left,
            top: snapLine(collapsedRect.top - drawnRect.top),
          };
        }
      } catch {
        // Fall back to the origin if the DOM node is temporarily out of sync.
      }
    }
    return { left: 0, top: 0 };
  }

  function measureCharWidth() {
    if (!glyphEl) return;
    const width = glyphEl.getBoundingClientRect().width / 100;
    if (width > 0 && Math.abs(width - charWidth) > 0.005) {
      charWidth = width;
    }
  }

  function measureNow() {
    if (!innerEl || !scroller || !promptEl || contentWidth <= 0) return;

    const promptMeasured = promptEl.offsetHeight;
    const heightUpdates: Array<[number, number]> = [];
    const nodes = innerEl.querySelectorAll<HTMLElement>("[data-entry-id]");
    for (const node of nodes) {
      const id = Number(node.dataset.entryId);
      const height = node.offsetHeight;
      const previous = measured.get(id);
      if (previous === undefined || Math.abs(previous - height) > 0.1) {
        heightUpdates.push([id, height]);
      }
    }

    if (heightUpdates.length > 0) {
      const previousOffsets = offsets;
      const startIndex = lowerBoundBottom(previousOffsets, entries.length, scrollTop);
      const anchorEntry = entries[Math.min(startIndex, entries.length - 1)];
      const anchorOffset = startIndex < entries.length ? previousOffsets[startIndex] - scrollTop : 0;

      for (const [id, height] of heightUpdates) measured.set(id, height);
      measureVersion++;

      if (!atBottom && anchorEntry) {
        const anchorId = anchorEntry.id;
        const relation = anchorOffset;
        tick().then(() => {
          if (!scroller || atBottom) return;
          const idx = entries.findIndex((entry) => entry.id === anchorId);
          if (idx >= 0) {
            const target = offsets[idx] - relation;
            scroller.scrollTop = target;
            scrollTop = scroller.scrollTop;
          }
        });
      }
    }

    if (Math.abs(promptHeight - promptMeasured) > 0.1) {
      promptHeight = promptMeasured;
    }
  }

  function handleResize() {
    if (!scroller || !innerEl) return;
    const width = innerEl.clientWidth;
    const height = scroller.clientHeight;
    if (Math.abs(height - viewportHeight) > 0.5) viewportHeight = height;

    if (width > 0 && Math.abs(width - contentWidth) > 0.5) {
      const previousOffsets = offsets;
      const startIndex = lowerBoundBottom(previousOffsets, entries.length, scrollTop);
      const anchorEntry = entries[startIndex];
      const anchorOffset = anchorEntry ? previousOffsets[startIndex] - scrollTop : 0;

      contentWidth = width;
      measured.clear();
      measureVersion++;
      promptHeight = estimatePromptHeight(prompt, width, charWidth);

      if (!atBottom && anchorEntry) {
        const anchorId = anchorEntry.id;
        const relation = anchorOffset;
        tick().then(() => {
          if (!scroller || atBottom) return;
          const idx = entries.findIndex((entry) => entry.id === anchorId);
          if (idx >= 0) {
            scroller.scrollTop = offsets[idx] - relation;
            scrollTop = scroller.scrollTop;
          }
        });
      }
    }
  }

  function handleScroll() {
    if (!scroller) return;
    scrollTop = scroller.scrollTop;
    const max = scroller.scrollHeight - scroller.clientHeight;
    atBottom = max - scroller.scrollTop <= 2;
  }

  function restartBlink() {
    if (blinkTimer !== undefined) clearTimeout(blinkTimer);
    blinkTimer = undefined;
    cursorVisible = true;
    if (destroyed || !windowFocused || selStart !== selEnd) return;
    blinkTimer = setTimeout(tickBlink, BLINK_MS);
  }

  function tickBlink() {
    cursorVisible = !cursorVisible;
    if (destroyed || !windowFocused || selStart !== selEnd) {
      cursorVisible = true;
      return;
    }
    blinkTimer = setTimeout(tickBlink, BLINK_MS);
  }

  function syncSelection() {
    if (!textarea) return;
    selStart = textarea.selectionStart ?? prompt.length;
    selEnd = textarea.selectionEnd ?? prompt.length;
  }

  function syncSelectionAndBlink() {
    syncSelection();
    restartBlink();
  }

  function resetInputScroll() {
    if (!textarea) return;
    textarea.scrollTop = 0;
    textarea.scrollLeft = 0;
  }

  function handleInput() {
    if (!textarea) return;
    prompt = textarea.value;
    autocompleteDismissed = false;
    resetInputScroll();
    syncSelection();
    restartBlink();
  }

  function handleCompositionStart() {
    composing = true;
  }

  function handleCompositionEnd() {
    composing = false;
    handleInput();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing || composing) return;

    const key = event.key;
    const meta = event.metaKey;
    const ctrl = event.ctrlKey;
    const alt = event.altKey;
    const shift = event.shiftKey;

    if (meta && !ctrl && !alt && key.toLowerCase() === "w") {
      event.preventDefault();
      void onHide();
      return;
    }
    if (ctrl && !meta && !alt && !shift && key.toLowerCase() === "l") {
      event.preventDefault();
      void onClear();
      return;
    }
    if (key === "Escape" && autocompleteOpen) {
      event.preventDefault();
      autocompleteDismissed = true;
      autocompleteIndex = 0;
      return;
    }
    if (key === "Tab" && !meta && !ctrl && !alt) {
      event.preventDefault();
      if (autocompleteOpen) acceptAutocomplete();
      return;
    }
    if (key === "Enter" && !shift) {
      event.preventDefault();
      if (autocompleteOpen) {
        const item = autocomplete.items[selectedIndex];
        if (item) submitPrompt(item.run);
      } else {
        submitPrompt();
      }
      return;
    }
    if (key === "ArrowUp" && !meta && !ctrl && !alt && !shift) {
      event.preventDefault();
      if (autocompleteOpen) moveAutocomplete(-1);
      else void stepHistory(-1);
      return;
    }
    if (key === "ArrowDown" && !meta && !ctrl && !alt && !shift) {
      event.preventDefault();
      if (autocompleteOpen) moveAutocomplete(1);
      else void stepHistory(1);
      return;
    }
  }

  function moveAutocomplete(delta: number) {
    const count = autocomplete.items.length;
    if (count === 0) return;
    autocompleteIndex = (selectedIndex + delta + count) % count;
  }

  function acceptAutocomplete() {
    const item = autocomplete.items[selectedIndex];
    if (!item) return;
    autocompleteDismissed = false;
    void setPrompt(item.value);
  }

  function submitPrompt(override?: string) {
    if (!textarea) return;
    syncSelection();
    const text = override ?? prompt;
    if (text.trim().length === 0) {
      restartBlink();
      return;
    }
    void onSubmit(text);
    prompt = "";
    textarea.value = "";
    selStart = 0;
    selEnd = 0;
    selectionRects = [];
    textarea.setSelectionRange(0, 0);
    resetInputScroll();
    historyIndex = history.length;
    draft = "";
    autocompleteDismissed = false;
    autocompleteIndex = 0;
    restartBlink();
    textarea.focus({ preventScroll: true });
  }

  async function setPrompt(value: string, keepAutocomplete = true) {
    prompt = value;
    autocompleteDismissed = !keepAutocomplete;
    await tick();
    if (!textarea) return;
    if (textarea.value !== value) textarea.value = value;
    const end = value.length;
    textarea.setSelectionRange(end, end);
    resetInputScroll();
    selStart = end;
    selEnd = end;
    restartBlink();
    textarea.focus({ preventScroll: true });
  }

  async function stepHistory(delta: number) {
    const len = history.length;
    if (len === 0) return;
    if (delta < 0) {
      if (historyIndex === len) draft = prompt;
      historyIndex = Math.max(0, Math.min(historyIndex - 1, len - 1));
    } else {
      if (historyIndex >= len) return;
      historyIndex++;
    }
    const next = historyIndex >= len ? draft : history[historyIndex];
    await setPrompt(next, false);
  }

  function handleStreamPointerDown(event: PointerEvent) {
    if (event.target === textarea) return;
    event.preventDefault();
    textarea?.focus({ preventScroll: true });
    restartBlink();
  }

  function handleWindowFocus() {
    windowFocused = true;
    textarea?.focus({ preventScroll: true });
    restartBlink();
  }

  function handleWindowBlur() {
    windowFocused = false;
  }

  function handleSelectionChange() {
    if (document.activeElement !== textarea) return;
    syncSelection();
    restartBlink();
  }

  // Keep the history cursor at the end of the list when history grows while idle.
  $effect(() => {
    const len = history.length;
    if (len !== historyLen) {
      const wasAtEnd = historyIndex >= historyLen;
      historyIndex = wasAtEnd ? len : Math.min(historyIndex, len);
      historyLen = len;
    }
  });

  // A changed query starts at the first autocomplete item.
  $effect(() => {
    const key = autocomplete.key;
    if (key !== autocompleteKey) {
      autocompleteKey = key;
      autocompleteIndex = 0;
    }
  });

  // Switching sessions reloads the stream at the bottom.
  $effect(() => {
    const id = sessionId;
    if (id === lastSessionId) return;
    lastSessionId = id;
    atBottom = true;
    tick().then(() => {
      if (!scroller) return;
      scroller.scrollTop = scroller.scrollHeight;
      scrollTop = scroller.scrollTop;
    });
  });

  // Cursor geometry follows the drawn text, selection and width.
  $effect(() => {
    void prompt;
    void selStart;
    void selEnd;
    void contentWidth;
    void charWidth;
    updateGeometry();
  });

  // Measure only what is on screen; estimates stand in for the rest.
  $effect(() => {
    void visibleItems;
    void prompt;
    void contentWidth;
    void charWidth;
    measureNow();
  });

  // Follow the bottom only while the owner is already there.
  $effect(() => {
    const total = totalHeight;
    const height = viewportHeight;
    void total;
    void height;
    if (!atBottom || !scroller) return;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (Math.abs(scroller.scrollTop - max) > 0.5) {
      scroller.scrollTop = max;
    }
    const applied = scroller.scrollTop;
    if (untrack(() => scrollTop) !== applied) scrollTop = applied;
  });

  // Clearing the view puts the prompt at the top and resumes following.
  $effect(() => {
    if (entries.length !== 0) return;
    if (scroller && scroller.scrollTop !== 0) scroller.scrollTop = 0;
    if (untrack(() => scrollTop) !== 0) scrollTop = 0;
    if (!untrack(() => atBottom)) atBottom = true;
  });

  // Blinking pauses while there is a selection or the window is inactive.
  $effect(() => {
    void windowFocused;
    void hasSelection;
    restartBlink();
    return () => {
      if (blinkTimer !== undefined) {
        clearTimeout(blinkTimer);
        blinkTimer = undefined;
      }
    };
  });

  onMount(() => {
    destroyed = false;
    textarea?.focus({ preventScroll: true });
    syncSelection();
    restartBlink();
    onPromptReady?.();

    const resizeObserver = new ResizeObserver(() => handleResize());
    if (scroller) resizeObserver.observe(scroller);
    handleResize();
    measureCharWidth();

    const onFontsDone = () => {
      const previous = charWidth;
      measureCharWidth();
      if (Math.abs(previous - charWidth) > 0.005) {
        measured.clear();
        measureVersion++;
      }
    };
    document.fonts?.ready.then(() => {
      if (!destroyed) onFontsDone();
    });
    document.fonts?.addEventListener("loadingdone", onFontsDone);

    document.addEventListener("selectionchange", handleSelectionChange);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("resize", handleResize);

    return () => {
      destroyed = true;
      if (blinkTimer !== undefined) clearTimeout(blinkTimer);
      resizeObserver.disconnect();
      document.fonts?.removeEventListener("loadingdone", onFontsDone);
      document.removeEventListener("selectionchange", handleSelectionChange);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("resize", handleResize);
    };
  });
</script>

<div class="terminal">
  <span class="measure-glyph" bind:this={glyphEl} aria-hidden="true">0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000</span>
  <div class="stream" role="presentation" bind:this={scroller} onscroll={handleScroll} onpointerdown={handleStreamPointerDown}>
    <div class="stream-inner" bind:this={innerEl} style="height: {totalHeight}px">
      {#each visibleItems as item (item.entry.id)}
        <div class="entry {item.entry.kind}" data-entry-id={item.entry.id} style="top: {item.top}px">
          {#if item.entry.kind === "agent"}
            <div class="entry-grid">
              <div class="content">{item.entry.content}</div>
            </div>
          {:else}
            <div class="entry-grid">
              <span class="prefix">{prefixFor(item.entry.kind)}</span>
              <div class="content">{item.entry.content}</div>
            </div>
          {/if}
        </div>
      {/each}

      <div class="prompt" bind:this={promptEl} style="top: {offsets[entries.length]}px">
        <div class="prompt-grid">
          <span class="prompt-prefix" aria-hidden="true">&gt;</span>
          <div class="prompt-content">
            <div class="drawn" bind:this={drawnEl}>
              <div class="selection-layer" aria-hidden="true">
                {#each selectionRects as rect, i (i)}
                  <div
                    class="selection-rect"
                    style="left: {rect.left}px; top: {rect.top}px; width: {rect.width}px; height: {rect.height}px"
                  ></div>
                {/each}
              </div>
              <div class="text"><span class="text-content" bind:this={textEl}>{prompt}</span>{#if prompt.endsWith("\n")}<span class="eol">&#8203;</span>{/if}</div>
              {#if windowFocused && !hasSelection}
                <div
                  class={cursorVisible ? "cursor" : "cursor blink-off"}
                  style="left: {cursorLeft}px; top: {cursorTop}px; width: {charWidth}px; height: {LINE_HEIGHT}px"
                ></div>
              {/if}
            </div>
            <textarea
              class="input"
              bind:this={textarea}
              value={prompt}
              wrap="soft"
              spellcheck="false"
              autocorrect="off"
              autocomplete="off"
              autocapitalize="off"
              aria-label="Prompt"
              oninput={handleInput}
              onkeydown={handleKeydown}
              oncompositionstart={handleCompositionStart}
              oncompositionend={handleCompositionEnd}
              onselect={syncSelectionAndBlink}
              onkeyup={syncSelectionAndBlink}
              onmouseup={syncSelectionAndBlink}
              onpointerup={syncSelectionAndBlink}
            ></textarea>
          </div>
        </div>
      </div>

      {#if autocompleteOpen}
        <div
          class="autocomplete"
          role="listbox"
          style="top: {offsets[entries.length] + promptHeight - BOTTOM_PAD}px"
        >
          {#each autocomplete.items as item, i (`${autocomplete.key}:${i}`)}
            <div
              class={i === selectedIndex ? "autocomplete-item selected" : "autocomplete-item"}
              role="option"
              aria-selected={i === selectedIndex}
            >
              <span class="autocomplete-marker">{i === selectedIndex ? "›" : " "}</span>
              <span class="autocomplete-label">{item.label}</span>
              <span class="autocomplete-desc">{item.description}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
