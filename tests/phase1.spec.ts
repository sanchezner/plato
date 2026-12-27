import { expect, test, type Page } from "@playwright/test";

const INPUT = ".input";

async function openApp(page: Page, query = "") {
  await page.goto(`/${query}`);
  await expect(page.locator(INPUT)).toBeFocused();
  await expect(page.locator(".prompt")).toBeVisible();
}

async function runLine(page: Page, text: string) {
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
}

test("typing slash opens a minimal autocomplete list under the prompt", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("/");

  const list = page.locator(".autocomplete");
  await expect(list).toBeVisible();
  await expect(list.locator(".autocomplete-item")).toHaveCount(6);
  const labels = await list.locator(".autocomplete-label").allTextContents();
  expect(labels).toEqual([
    "/help",
    "/new [title]",
    "/resume <session>",
    "/sessions",
    "/search <text>",
    "/clear",
  ]);
  const descriptions = await list.locator(".autocomplete-desc").allTextContents();
  expect(descriptions).toContain("List commands");
  expect(descriptions).toContain("Switch to an existing session");
  expect(descriptions).toContain("Search past sessions");

  // Part of the stream, directly under the drawn prompt, with no box or shadow.
  const layout = await page.evaluate(() => {
    const drawn = document.querySelector(".drawn")!.getBoundingClientRect();
    const list = document.querySelector(".autocomplete") as HTMLElement;
    const rect = list.getBoundingClientRect();
    const cs = getComputedStyle(list);
    const item = list.querySelector(".autocomplete-item") as HTMLElement;
    const ics = getComputedStyle(item);
    return {
      insideStreamInner: list.parentElement?.classList.contains("stream-inner") ?? false,
      listTop: rect.top,
      drawnBottom: drawn.bottom,
      background: cs.backgroundColor,
      border: cs.borderTopWidth,
      shadow: cs.boxShadow,
      itemBackground: ics.backgroundColor,
      itemBorder: ics.borderTopWidth,
    };
  });
  expect(layout.insideStreamInner).toBe(true);
  expect(layout.listTop).toBeCloseTo(layout.drawnBottom, 0);
  expect(layout.background).toBe("rgba(0, 0, 0, 0)");
  expect(layout.border).toBe("0px");
  expect(layout.shadow).toBe("none");
  expect(layout.itemBackground).toBe("rgba(0, 0, 0, 0)");
  expect(layout.itemBorder).toBe("0px");

  // The first item starts selected.
  await expect(page.locator(".autocomplete-item").first()).toHaveClass(/selected/);
  await expect(page.locator(".autocomplete-item.selected .autocomplete-label")).toHaveText("/help");

  // Filtering happens on every keystroke.
  await page.keyboard.type("re");
  await expect(page.locator(".autocomplete-item")).toHaveCount(1);
  await expect(page.locator(".autocomplete-label")).toHaveText("/resume <session>");

  // Up and Down move the selection.
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".autocomplete-item")).toHaveCount(6);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".autocomplete-item.selected .autocomplete-label")).toHaveText(
    "/resume <session>",
  );
  await page.keyboard.press("ArrowUp");
  await expect(page.locator(".autocomplete-item.selected .autocomplete-label")).toHaveText(
    "/new [title]",
  );

  // Escape closes it without touching the prompt; typing reopens it.
  await page.keyboard.press("Escape");
  await expect(page.locator(".autocomplete")).toHaveCount(0);
  await expect(page.locator(INPUT)).toHaveValue("/");
  await page.keyboard.type("h");
  await expect(page.locator(".autocomplete")).toBeVisible();
  await expect(page.locator(".autocomplete-label")).toHaveText("/help");
});

test("tab completes commands and session titles for /resume", async ({ page }) => {
  await openApp(page);

  // Complete a command name; a no-arg command gets a space and closes the list.
  await page.keyboard.type("/he");
  await page.keyboard.press("Tab");
  await expect(page.locator(INPUT)).toHaveValue("/help ");
  await expect(page.locator(".autocomplete")).toHaveCount(0);

  // Make two sessions.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await runLine(page, "/new algebra");
  await expect(page.locator(".header-session")).toHaveText("algebra");
  await runLine(page, "/new geometry");
  await expect(page.locator(".header-session")).toHaveText("geometry");

  // Completing an argument lists session titles.
  await page.keyboard.type("/re");
  await expect(page.locator(".autocomplete-label")).toHaveText("/resume <session>");
  await page.keyboard.press("Tab");
  await expect(page.locator(INPUT)).toHaveValue("/resume ");
  await expect(page.locator(".autocomplete-item")).toHaveCount(3);
  const titles = await page.locator(".autocomplete-label").allTextContents();
  expect(titles).toEqual(["geometry", "algebra", "new session"]);
  await expect(page.locator(".autocomplete-desc").first()).toHaveText("session #3 (current)");

  // Typing filters the session titles and Tab completes the title.
  await page.keyboard.type("alg");
  await expect(page.locator(".autocomplete-item")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(page.locator(INPUT)).toHaveValue("/resume algebra");
  await page.keyboard.press("Enter");
  await expect(page.locator(".header-session")).toHaveText("algebra");
  await expect(page.locator(INPUT)).toHaveValue("");
});

test("up/down selects and enter runs the selected completion", async ({ page }) => {
  await openApp(page);
  await runLine(page, "/new algebra");
  await runLine(page, "/new geometry");

  await page.keyboard.type("/resume ");
  await expect(page.locator(".autocomplete-item")).toHaveCount(3);
  // geometry is first (current), then algebra.
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".autocomplete-item.selected .autocomplete-label")).toHaveText("algebra");
  await page.keyboard.press("Enter");
  await expect(page.locator(".header-session")).toHaveText("algebra");
  await expect(page.locator(INPUT)).toHaveValue("");
  // The algebra session reloads its own stream.
  await expect(page.locator(".entry.user .content").last()).toHaveText("/new geometry");
});

test("help, sessions, search and clear work across sessions", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("the secret line about mitochondria");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.user")).toHaveCount(1);

  // /help is generated from the same single command registry.
  await runLine(page, "/help");
  for (const name of ["/help", "/new", "/resume", "/sessions", "/search", "/clear"]) {
    await expect(page.locator(".entry.system", { hasText: name }).first()).toBeVisible();
  }
  await expect(page.locator(".entry.system", { hasText: "Search past sessions" })).toBeVisible();

  // /new starts a fresh session and updates the header.
  await runLine(page, "/new biology");
  await expect(page.locator(".header-session")).toHaveText("biology");
  await expect(page.locator(".entry")).toHaveCount(0);
  await page.keyboard.type("another note about cells");
  await page.keyboard.press("Enter");

  // /search finds the old line from the previous session.
  await runLine(page, "/search mitochondria");
  await expect(
    page.locator(".entry.system", { hasText: "[new session] the secret line about mitochondria" }),
  ).toBeVisible();

  // /sessions lists both sessions and marks the current one.
  await runLine(page, "/sessions");
  await expect(page.locator(".entry.system", { hasText: "* #2 biology" })).toBeVisible();
  await expect(page.locator(".entry.system", { hasText: "#1 new session" })).toBeVisible();

  // /clear clears the view but keeps the data searchable.
  await runLine(page, "/clear");
  await expect(page.locator(".entry")).toHaveCount(0);
  await expect(page.locator(INPUT)).toBeFocused();
  await runLine(page, "/search cells");
  await expect(
    page.locator(".entry.system", { hasText: "[biology] another note about cells" }),
  ).toBeVisible();

  // /resume switches back and reloads the old session's lines.
  await runLine(page, "/resume new session");
  await expect(page.locator(".header-session")).toHaveText("new session");
  await expect(
    page.locator(".entry.user .content", { hasText: "the secret line about mitochondria" }),
  ).toBeVisible();
});

test("history browsing past commands does not open autocomplete", async ({ page }) => {
  await openApp(page);
  await runLine(page, "/new algebra");
  await runLine(page, "/sessions");
  await expect(page.locator(".entry.system", { hasText: "algebra" })).toBeVisible();

  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("/sessions");
  await expect(page.locator(".autocomplete")).toHaveCount(0);

  await page.keyboard.press("ArrowUp");
  await expect(page.locator(INPUT)).toHaveValue("/new algebra");
  await expect(page.locator(".autocomplete")).toHaveCount(0);

  await page.keyboard.press("ArrowDown");
  await expect(page.locator(INPUT)).toHaveValue("/sessions");
  await expect(page.locator(".autocomplete")).toHaveCount(0);

  // Typing after history retrieval opens autocomplete again.
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("/he");
  await expect(page.locator(".autocomplete")).toBeVisible();
});

test("unknown slash commands report an error", async ({ page }) => {
  await openApp(page);
  await page.keyboard.type("/nope");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(page.locator(".entry.error", { hasText: "unknown command: /nope" })).toBeVisible();
});
