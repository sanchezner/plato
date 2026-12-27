import { expect, test, type Page } from "@playwright/test";

const INPUT = ".input";
const STREAM = ".stream";

async function openApp(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.locator(INPUT)).toBeFocused();
  await expect(page.locator(".prompt")).toBeVisible();
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const drawn = document.querySelector(".drawn")!.getBoundingClientRect();
    const cursorEl = document.querySelector(".cursor") as HTMLElement | null;
    const cursor = cursorEl?.getBoundingClientRect();
    const textarea = document.querySelector(".input") as HTMLTextAreaElement;
    const content = document.querySelector(".text-content") as HTMLElement;
    const text = document.querySelector(".text")!.getBoundingClientRect();
    return {
      drawnLeft: drawn.left,
      drawnTop: drawn.top,
      drawnHeight: drawn.height,
      textHeight: text.height,
      cursor: cursor
        ? {
            left: cursor.left - drawn.left,
            top: cursor.top - drawn.top,
            width: cursor.width,
            height: cursor.height,
          }
        : null,
      value: textarea.value,
      selectionStart: textarea.selectionStart,
      selectionEnd: textarea.selectionEnd,
      scrollTop: textarea.scrollTop,
      scrollHeight: textarea.scrollHeight,
      clientHeight: textarea.clientHeight,
      contentText: content.textContent,
      contentWidth: content.getBoundingClientRect().width,
    };
  });
}

async function charWidth(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.querySelector(".measure-glyph")!;
    return el.getBoundingClientRect().width / 100;
  });
}

test("layout and header match the terminal spec", async ({ page }) => {
  await openApp(page);

  const body = await page.evaluate(() => {
    const cs = getComputedStyle(document.body);
    const header = document.querySelector(".header") as HTMLElement;
    const hcs = getComputedStyle(header);
    const stream = document.querySelector(".stream") as HTMLElement;
    const scs = getComputedStyle(stream);
    const input = document.querySelector(".input") as HTMLTextAreaElement;
    return {
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      lineHeight: cs.lineHeight,
      headerText: header.textContent?.replace(/\s+/g, " ").trim(),
      headerPrefixText: header.querySelector(".header-prefix")!.textContent,
      headerHeight: header.getBoundingClientRect().height,
      headerPaddingLeft: hcs.paddingLeft,
      headerBackground: hcs.backgroundColor,
      headerBorder: hcs.borderBottomWidth,
      headerWeight: hcs.fontWeight,
      headerDrag: header.hasAttribute("data-tauri-drag-region"),
      headerTop: header.getBoundingClientRect().top,
      streamPaddingLeft: scs.paddingLeft,
      streamPaddingRight: scs.paddingRight,
      streamWidth: stream.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      entryCount: document.querySelectorAll(".entry").length,
      spellcheck: input.getAttribute("spellcheck"),
      autocorrect: input.getAttribute("autocorrect"),
      buttons: document.querySelectorAll("button").length,
      aside: document.querySelectorAll("aside").length,
      dialogs: document.querySelectorAll("dialog").length,
    };
  });

  expect(body.fontFamily).toContain("JetBrains Mono");
  expect(body.fontSize).toBe("13px");
  expect(body.lineHeight).toBe("20px");
  expect(body.headerText).toBe("plato > new session");
  expect(body.headerPrefixText).toBe("plato > ");
  expect(body.headerHeight).toBe(28);
  expect(body.headerPaddingLeft).toBe("80px");
  expect(body.headerTop).toBe(0);
  expect(body.headerWeight).toBe("400");
  expect(body.headerBorder).toBe("0px");
  expect(body.headerDrag).toBe(true);
  expect(body.streamPaddingLeft).toBe("8px");
  expect(body.streamPaddingRight).toBe("8px");
  expect(body.streamWidth).toBe(body.viewportWidth);
  expect(body.entryCount).toBe(0);
  expect(body.spellcheck).toBe("false");
  expect(body.autocorrect).toBe("off");
  expect(body.buttons).toBe(0);
  expect(body.aside).toBe(0);
  expect(body.dialogs).toBe(0);

  // A system entry is dim and starts with ·.
  await page.evaluate(() => (window as any).__platoMock.pushEntry("system", "system note"));
  const sys = await page.evaluate(() => {
    const entry = document.querySelector(".entry.system") as HTMLElement;
    const prefix = entry.querySelector(".prefix") as HTMLElement;
    const content = entry.querySelector(".content") as HTMLElement;
    return {
      prefixText: prefix.textContent,
      prefixColor: getComputedStyle(prefix).color,
      contentColor: getComputedStyle(content).color,
    };
  });
  expect(sys.prefixText).toBe("·");
  expect(sys.prefixColor).toBe("rgb(119, 116, 109)");
  expect(sys.contentColor).toBe("rgb(119, 116, 109)");

  // Fullscreen removes the space reserved for the window buttons.
  await page.evaluate(() => (window as any).__platoMock.setFullscreen(true));
  await expect(page.locator(".app")).toHaveClass(/fullscreen/);
  const fsPadding = await page.locator(".header").evaluate((el) => getComputedStyle(el).paddingLeft);
  expect(fsPadding).toBe("8px");
  await page.evaluate(() => (window as any).__platoMock.setFullscreen(false));
  await expect(page.locator(".app")).not.toHaveClass(/fullscreen/);
});

test("a long session title truncates with an ellipsis and the header stays one line", async ({ page }) => {
  const longTitle =
    "a very long session title that should be truncated with an ellipsis because it cannot fit in the header row at all";
  await openApp(page, `?title=${encodeURIComponent(longTitle)}`);
  await expect(page.locator(".header-session")).toHaveText(longTitle);

  const info = await page.evaluate(() => {
    const session = document.querySelector(".header-session") as HTMLElement;
    const sessionRect = session.getBoundingClientRect();
    const prefixRect = document.querySelector(".header-prefix")!.getBoundingClientRect();
    const cs = getComputedStyle(session);
    const headerRect = document.querySelector(".header")!.getBoundingClientRect();
    return {
      headerHeight: headerRect.height,
      sessionLeft: sessionRect.left,
      sessionRight: sessionRect.right,
      prefixRight: prefixRect.right,
      viewportWidth: window.innerWidth,
      clientWidth: session.clientWidth,
      scrollWidth: session.scrollWidth,
      overflow: cs.textOverflow,
      whiteSpace: cs.whiteSpace,
      lineHeight: cs.lineHeight,
      fontWeight: cs.fontWeight,
    };
  });
  expect(info.headerHeight).toBe(28);
  expect(info.lineHeight).toBe("20px");
  expect(info.fontWeight).toBe("400");
  expect(info.overflow).toBe("ellipsis");
  expect(info.whiteSpace).toBe("nowrap");
  expect(info.scrollWidth).toBeGreaterThan(info.clientWidth);
  expect(info.sessionLeft).toBeCloseTo(info.prefixRight, 0);
  expect(info.sessionRight).toBeCloseTo(info.viewportWidth - 8, 0);
});

test("fonts are bundled, not fetched from a remote origin", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await openApp(page);
  await page.evaluate(() => document.fonts.ready);
  const fontRequests = requests.filter((url) => /\.(woff2?|ttf|otf)(\?|$)/.test(url));
  expect(fontRequests.length).toBeGreaterThan(0);
  for (const url of fontRequests) {
    expect(new URL(url).host).toBe("127.0.0.1:1420");
  }
  const loaded = await page.evaluate(() => document.fonts.check('13px "JetBrains Mono"'));
  expect(loaded).toBe(true);
});

test("enter sends a user line and keeps the prompt focused", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("hello plato");
  await page.keyboard.press("Enter");

  const user = page.locator(".entry.user").last();
  await expect(user).toBeVisible();
  await expect(user.locator(".prefix")).toHaveText(">");
  await expect(user.locator(".content")).toHaveText("hello plato");
  const userPrefixColor = await user.locator(".prefix").evaluate((el) => getComputedStyle(el).color);
  expect(userPrefixColor).toBe("rgb(232, 164, 92)");
  await expect(page.locator(INPUT)).toHaveValue("");
  await expect(page.locator(INPUT)).toBeFocused();
  await expect(page.locator(".cursor")).toBeVisible();

  // Agent text has no prefix element; errors use ! and their own color.
  await page.evaluate(() => {
    (window as any).__platoMock.pushEntry("agent", "an agent paragraph");
    (window as any).__platoMock.pushEntry("error", "something broke");
  });
  const agent = page.locator(".entry.agent").last();
  await expect(agent.locator(".content")).toHaveText("an agent paragraph");
  await expect(agent.locator(".prefix")).toHaveCount(0);
  const error = page.locator(".entry.error").last();
  await expect(error.locator(".prefix")).toHaveText("!");
  expect(await error.locator(".prefix").evaluate((el) => getComputedStyle(el).color)).toBe(
    "rgb(240, 113, 120)",
  );
});

test("shift+enter adds lines and the block cursor follows them", async ({ page }) => {
  await openApp(page);
  const ch = await charWidth(page);

  await page.keyboard.type("first");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second");

  let g = await geometry(page);
  expect(g.value).toBe("first\nsecond");
  expect(g.contentText).toBe("first\nsecond");
  expect(g.drawnHeight).toBe(40);
  expect(g.cursor).not.toBeNull();
  expect(g.cursor!.top).toBeCloseTo(20, 0);
  expect(g.cursor!.left).toBeCloseTo(6 * ch, 0);
  expect(g.cursor!.width).toBeCloseTo(ch, 1);
  expect(g.cursor!.height).toBe(20);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);

  // A trailing newline leaves the cursor at the start of the next line.
  await page.keyboard.press("Shift+Enter");
  g = await geometry(page);
  expect(g.value).toBe("first\nsecond\n");
  expect(g.drawnHeight).toBe(60);
  expect(g.cursor!.top).toBeCloseTo(40, 0);
  expect(g.cursor!.left).toBeCloseTo(0, 0);
  expect(g.cursor!.height).toBe(20);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);

  // Enter without shift sends the whole multi-line message.
  await page.keyboard.type("third line");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.user .content").last()).toHaveText("first\nsecond\nthird line");
  await expect(page.locator(INPUT)).toHaveValue("");
  expect((await geometry(page)).drawnHeight).toBe(20);
});

test("cursor is correct when input wraps, including after resize", async ({ page }) => {
  await openApp(page);
  const ch = await charWidth(page);
  const width = await page.locator(".prompt-content").evaluate((el) => el.getBoundingClientRect().width);
  const cols = Math.floor(width / ch);
  expect(cols).toBeGreaterThan(20);

  // No spaces: overflow-wrap:anywhere gives a deterministic number of lines.
  const text = "a".repeat(cols + 5);
  await page.keyboard.insertText(text);
  let g = await geometry(page);
  expect(g.value).toBe(text);
  expect(g.drawnHeight).toBe(40);
  expect(g.cursor!.top).toBeCloseTo(20, 0);
  expect(g.cursor!.left).toBeCloseTo(5 * ch, 0);
  expect(g.cursor!.height).toBe(20);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);

  // Widen a little so the text fits on one line again.
  await page.setViewportSize({ width: 1200, height: 640 });
  await expect.poll(async () => (await geometry(page)).drawnHeight).toBe(20);
  await expect.poll(async () => (await geometry(page)).cursor!.top).toBe(0);
  g = await geometry(page);
  expect(g.cursor!.top).toBeCloseTo(0, 0);
  const widerCh = await charWidth(page);
  expect(g.cursor!.left).toBeCloseTo((cols + 5) * widerCh, 0);

  // Back to a narrow window: text wraps again and the cursor lands on line 2.
  await page.setViewportSize({ width: 340, height: 640 });
  await expect.poll(async () => (await geometry(page)).drawnHeight).toBeGreaterThan(20);
  g = await geometry(page);
  const narrowWidth = await page.locator(".prompt-content").evaluate((el) => el.getBoundingClientRect().width);
  const narrowCh = await charWidth(page);
  const narrowCols = Math.floor(narrowWidth / narrowCh);
  const expectedLines = Math.ceil(text.length / narrowCols);
  const expectedLastCols = text.length - (expectedLines - 1) * narrowCols;
  expect(g.drawnHeight).toBe(expectedLines * 20);
  await expect.poll(async () => (await geometry(page)).cursor!.top).toBe((expectedLines - 1) * 20);
  g = await geometry(page);
  expect(g.cursor!.top).toBeCloseTo((expectedLines - 1) * 20, 0);
  expect(g.cursor!.left).toBeCloseTo(expectedLastCols * narrowCh, 0);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);

  // No horizontal overflow from the terminal layout.
  const overflow = await page.evaluate(() => {
    const stream = document.querySelector(".stream") as HTMLElement;
    return stream.scrollWidth - stream.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test("paste, accents, emoji and direct insertion draw and advance the cursor", async ({ page }) => {
  await openApp(page);
  const ch = await charWidth(page);

  await page.keyboard.insertText("café");
  let g = await geometry(page);
  expect(g.value).toBe("café");
  expect(g.contentText).toBe("café");
  expect(g.cursor!.left).toBeCloseTo(4 * ch, 0);
  expect(g.cursor!.top).toBeCloseTo(0, 0);

  // Multiline paste with combining accents and an emoji.
  const pasted = "niño\nnaïve e\u0301\n😀 done";
  await page.keyboard.insertText(pasted);
  g = await geometry(page);
  expect(g.value).toBe("café" + pasted);
  expect(g.contentText).toBe("café" + pasted);
  expect(g.drawnHeight).toBe(60);
  expect(g.cursor!.top).toBeCloseTo(40, 0);
  expect(g.selectionStart).toBe(g.value.length);
  expect(g.cursor!.height).toBe(20);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);

  // Backspacing removes the last line exactly; the caret sits on the new empty line.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
  g = await geometry(page);
  expect(g.value).toBe("café" + "niño\nnaïve e\u0301\n");
  expect(g.drawnHeight).toBe(60);
  expect(g.cursor!.top).toBeCloseTo(40, 0);
  expect(g.cursor!.left).toBeCloseTo(0, 0);

  // Clearing everything returns the caret to the origin.
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  g = await geometry(page);
  expect(g.value).toBe("");
  expect(g.drawnHeight).toBe(20);
  expect(g.cursor!.top).toBeCloseTo(0, 0);
  expect(g.cursor!.left).toBeCloseTo(0, 0);

  // The block cursor covers the whole grapheme: stacked combining marks and a
  // ZWJ emoji both advance the caret by their full drawn width.
  for (const cluster of ["a\u0300\u0323", "👨‍👩‍👧‍👦"]) {
    await page.keyboard.insertText(cluster);
    await expect.poll(async () => (await geometry(page)).value).toBe(cluster);
    g = await geometry(page);
    expect(g.contentText).toBe(cluster);
    expect(g.cursor!.left).toBeCloseTo(g.contentWidth, 1);
    expect(g.cursor!.top).toBeCloseTo(0, 0);
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Backspace");
    await expect(page.locator(INPUT)).toHaveValue("");
  }

  // Real clipboard paste through the native shortcut path.
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("pasted café\nsecond line");
  });
  await page.keyboard.press("Meta+v");
  await expect.poll(async () => (await geometry(page)).value).toBe("pasted café\nsecond line");
  await expect.poll(async () => (await geometry(page)).cursor!.top).toBe(20);
  g = await geometry(page);
  expect(g.contentText).toBe("pasted café\nsecond line");
  expect(g.drawnHeight).toBe(40);
  expect(g.cursor!.left).toBeCloseTo(11 * ch, 0);
  expect(Math.abs(g.scrollHeight - g.clientHeight)).toBeLessThanOrEqual(1);
});

test("up and down walk history and preserve the draft", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("first");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  await page.keyboard.press("Enter");

  await page.keyboard.type("draft in progress");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("second");
  await expect.poll(async () => (await geometry(page)).cursor!.left).toBeGreaterThan(0);
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("first");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("first");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(INPUT)).toHaveValue("second");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(INPUT)).toHaveValue("draft in progress");

  // History is still there after a send and can hold multi-line input.
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("multi");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("multi\nline");
  const g = await geometry(page);
  expect(g.cursor!.top).toBeCloseTo(20, 0);
  expect(g.cursor!.left).toBeCloseTo(4 * (await charWidth(page)), 0);
});

test("cmd+w hides the window and keeps the draft", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    (window as any).__hideCount = 0;
    window.addEventListener("plato-mock-hide", () => {
      (window as any).__hideCount++;
    });
  });
  await page.keyboard.type("keep me");
  await page.keyboard.press("Meta+w");
  await expect.poll(async () => page.evaluate(() => (window as any).__hideCount)).toBe(1);
  await expect(page.locator(INPUT)).toHaveValue("keep me");
  await expect(page.locator(".entry.user")).toHaveCount(0);
  await expect(page.locator(".cursor")).toBeVisible();
});

test("ctrl+l clears the view but keeps the prompt and history", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("saved line");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.user")).toHaveCount(1);

  await page.keyboard.type("still typing");
  await page.keyboard.press("Control+l");
  await expect(page.locator(".entry")).toHaveCount(0);
  await expect(page.locator(INPUT)).toHaveValue("still typing");
  await expect(page.locator(INPUT)).toBeFocused();

  // History survives the clear.
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("saved line");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.user")).toHaveCount(1);
});

test("text selection is native and drawn over the invisible input", async ({ page }) => {
  await openApp(page);
  const ch = await charWidth(page);
  await page.keyboard.type("abcdef");

  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  let g = await geometry(page);
  expect(g.selectionStart).toBe(4);
  expect(g.selectionEnd).toBe(6);
  expect(g.cursor).toBeNull();
  const rects = await page.locator(".selection-rect").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, width: r.width, height: r.height };
    }),
  );
  expect(rects.length).toBe(1);
  expect(rects[0].width).toBeCloseTo(2 * ch, 0);
  expect(rects[0].height).toBe(20);

  // Copy works from the textarea selection.
  await page.evaluate(() => {
    const input = document.querySelector(".input") as HTMLTextAreaElement;
    (window as any).__copied = input.value.slice(input.selectionStart, input.selectionEnd);
  });
  expect(await page.evaluate(() => (window as any).__copied)).toBe("ef");

  // Collapsing the selection brings the cursor back.
  await page.keyboard.press("ArrowRight");
  g = await geometry(page);
  expect(g.selectionStart).toBe(6);
  expect(g.selectionEnd).toBe(6);
  await expect(page.locator(".selection-rect")).toHaveCount(0);
  await expect(page.locator(".cursor")).toBeVisible();
  expect(g.cursor!.left).toBeCloseTo(6 * ch, 0);

  // Drag-select with the mouse over the rendered prompt.
  const inputBox = await page.locator(INPUT).boundingBox();
  const drawnBox = await page.locator(".drawn").boundingBox();
  expect(inputBox).not.toBeNull();
  expect(drawnBox).not.toBeNull();
  // Select from the start of the text to the end of "abc".
  await page.mouse.move(drawnBox!.x + 1, drawnBox!.y + 10);
  await page.mouse.down();
  await page.mouse.move(drawnBox!.x + 3 * ch, drawnBox!.y + 10, { steps: 4 });
  await page.mouse.up();
  g = await geometry(page);
  expect(g.selectionEnd).toBeGreaterThan(0);
  expect(g.selectionEnd).toBeLessThan(6);
  await expect(page.locator(".selection-rect")).toHaveCount(1);
});

test("selection across wrapped and multi-line input draws one rect per line", async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 640 });
  await openApp(page);
  const ch = await charWidth(page);
  const width = await page.locator(".prompt-content").evaluate((el) => el.getBoundingClientRect().width);
  const cols = Math.floor(width / ch);
  const text = "a".repeat(cols + 5) + "\nsecond line";
  await page.keyboard.insertText(text);
  await expect.poll(async () => (await geometry(page)).drawnHeight).toBe(60);

  await page.keyboard.press("Meta+a");
  const g = await geometry(page);
  expect(g.selectionStart).toBe(0);
  expect(g.selectionEnd).toBe(text.length);
  expect(g.cursor).toBeNull();
  await expect(page.locator(".cursor")).toHaveCount(0);

  const rects = await page.locator(".selection-rect").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const drawn = document.querySelector(".drawn")!.getBoundingClientRect();
      return { left: r.left - drawn.left, top: r.top - drawn.top, width: r.width, height: r.height };
    }),
  );
  expect(rects).toHaveLength(3);
  expect(rects[0].top).toBeCloseTo(0, 0);
  expect(rects[1].top).toBeCloseTo(20, 0);
  expect(rects[2].top).toBeCloseTo(40, 0);
  for (const rect of rects) {
    expect(rect.height).toBe(20);
    expect(rect.width).toBeGreaterThan(0);
  }
  // First wrapped line, the overflowed "aaaaa", then "second line".
  expect(rects[0].width).toBeCloseTo(cols * ch, 0);
  expect(rects[1].width).toBeCloseTo(5 * ch, 1);
  expect(rects[2].width).toBeCloseTo(11 * ch, 1);
  expect(rects[0].left).toBeCloseTo(0, 0);
  expect(rects[1].left).toBeCloseTo(0, 0);
  expect(rects[2].left).toBeCloseTo(0, 0);

  // Copying the native selection yields the exact drawn input.
  const copied = await page.evaluate(() => {
    const input = document.querySelector(".input") as HTMLTextAreaElement;
    return input.value.slice(input.selectionStart, input.selectionEnd);
  });
  expect(copied).toBe(text);
  await page.keyboard.press("Backspace");
  await expect(page.locator(INPUT)).toHaveValue("");
});

test("5,000 entries are virtualized and new output only follows at the bottom", async ({ page }) => {
  await openApp(page, "?fake=5000");
  await expect(page.locator(".entry")).not.toHaveCount(0);
  await expect(page.locator(".entry").first()).toBeVisible();

  // Only a viewport-sized slice plus overscan is in the DOM.
  const renderedAtStart = await page.locator("[data-entry-id]").count();
  expect(renderedAtStart).toBeGreaterThan(5);
  expect(renderedAtStart).toBeLessThan(80);

  // Prompt is at the bottom and visible on launch.
  await expect(page.locator(INPUT)).toBeVisible();
  const bottomInfo = await page.evaluate(() => {
    const stream = document.querySelector(".stream") as HTMLElement;
    const max = stream.scrollHeight - stream.clientHeight;
    return {
      scrollTop: stream.scrollTop,
      max,
      totalHeight: parseFloat((document.querySelector(".stream-inner") as HTMLElement).style.height),
      lastRenderedId: Number(
        (document.querySelector("[data-entry-id]:last-of-type") as HTMLElement | null)?.dataset.entryId ??
          (Array.from(document.querySelectorAll("[data-entry-id]")).at(-1) as HTMLElement).dataset.entryId,
      ),
    };
  });
  expect(Math.abs(bottomInfo.scrollTop - bottomInfo.max)).toBeLessThanOrEqual(2);
  expect(bottomInfo.totalHeight).toBeGreaterThan(80_000);
  expect(bottomInfo.lastRenderedId).toBeGreaterThan(4980);

  // Scroll to the top: still only a small slice is drawn.
  await page.evaluate(() => {
    const stream = document.querySelector(".stream") as HTMLElement;
    stream.scrollTop = 0;
  });
  await expect
    .poll(async () => (await page.locator("[data-entry-id]").first().getAttribute("data-entry-id")) ?? "")
    .toBe("1");
  const renderedAtTop = await page.locator("[data-entry-id]").count();
  expect(renderedAtTop).toBeLessThan(80);

  // New output does not move the view while the owner is scrolled up.
  const before = await page.evaluate(() => (document.querySelector(".stream") as HTMLElement).scrollTop);
  await page.evaluate(() => (window as any).__platoMock.pushEntry("agent", "fresh output while reading"));
  await page.waitForTimeout(120);
  const after = await page.evaluate(() => (document.querySelector(".stream") as HTMLElement).scrollTop);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  await expect(page.locator(".entry.agent", { hasText: "fresh output while reading" })).toHaveCount(0);

  // Jump to the bottom: the prompt, last fake entry and new entry are drawn.
  await page.evaluate(() => {
    const stream = document.querySelector(".stream") as HTMLElement;
    stream.scrollTop = stream.scrollHeight;
  });
  await expect(page.locator(".entry.agent", { hasText: "fresh output while reading" })).toBeVisible();
  await expect(page.locator(INPUT)).toBeVisible();
  const renderedAtBottom = await page.locator("[data-entry-id]").count();
  expect(renderedAtBottom).toBeLessThan(80);

  // At the bottom, new output follows automatically.
  await page.evaluate(() => (window as any).__platoMock.pushEntry("agent", "followed output at bottom"));
  await expect(page.locator(".entry.agent", { hasText: "followed output at bottom" })).toBeVisible();
  const atBottom = await page.evaluate(() => {
    const stream = document.querySelector(".stream") as HTMLElement;
    return stream.scrollHeight - stream.clientHeight - stream.scrollTop;
  });
  expect(atBottom).toBeLessThanOrEqual(2);
});

test("a keypress reaches the drawn text within one frame with 5,000 entries", async ({ page }) => {
  await openApp(page, "?fake=5000");
  await expect(page.locator(".entry").first()).toBeVisible();

  await page.evaluate(() => {
    const input = document.querySelector(".input") as HTMLTextAreaElement;
    const content = document.querySelector(".text-content") as HTMLElement;
    const w = window as any;
    w.__latency = [] as number[];
    let keyTime = 0;
    input.addEventListener(
      "keydown",
      () => {
        keyTime = performance.now();
      },
      true,
    );
    const observer = new MutationObserver(() => {
      if (keyTime !== 0) {
        w.__latency.push(performance.now() - keyTime);
        keyTime = 0;
      }
    });
    observer.observe(content, { characterData: true, childList: true, subtree: true });
  });

  for (const key of ["h", "e", "l", "l", "o"]) {
    await page.keyboard.press(key);
    await expect(page.locator(".text-content")).toHaveText(/h|he|hel|hell|hello/);
  }
  const latency = await page.evaluate(() => (window as any).__latency as number[]);
  expect(latency.length).toBe(5);
  expect(Math.max(...latency)).toBeLessThan(16.7);
  await expect(page.locator(".text-content")).toHaveText("hello");

  // The cursor still tracks the drawn text at the bottom of 5,000 entries.
  const ch = await charWidth(page);
  const g = await geometry(page);
  expect(g.cursor!.left).toBeCloseTo(5 * ch, 0);
  expect(g.cursor!.top).toBeCloseTo(0, 0);
});
