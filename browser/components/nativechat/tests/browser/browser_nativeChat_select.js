/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const { NativeChatStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs"
);
const { QUICK_ANSWER_SYSTEM_PROMPT, SELECT_SYSTEM_PROMPT } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/nativechat/NativeChatSelect.sys.mjs"
  );
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const PAGE_URL =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "file_select.html";

let requests = [];
let customReply = null;

function idOf(prompt, line) {
  const match = prompt.match(new RegExp(`(F\\d+): ${line}`));
  ok(match, `The prompt lists ${line}`);
  return match?.[1];
}

function reply(body) {
  if (customReply) {
    return customReply(body);
  }
  const system = body.messages[0].content;
  if (system === QUICK_ANSWER_SYSTEM_PROMPT) {
    return "Paris";
  }
  if (system !== SELECT_SYSTEM_PROMPT) {
    return "B";
  }
  const prompt = body.messages.at(-1).content[0].text;
  return JSON.stringify({
    answer: "Paris; Pacific and Atlantic; Nile; Asia; Yes",
    select: [
      idOf(prompt, 'option "Paris"'),
      idOf(prompt, 'checkbox "Pacific"'),
      idOf(prompt, 'checkbox "Atlantic"'),
      idOf(prompt, 'option "Yes"'),
    ],
    type: { [idOf(prompt, 'text field "Longest river in Africa"')]: "Nile" },
    choose: { [idOf(prompt, 'dropdown "Continent of Japan"')]: "c" },
  });
}

async function hoverElement(browser, selector) {
  await BrowserTestUtils.synthesizeMouseAtCenter(
    selector,
    { type: "mousemove" },
    browser
  );
}

const UNANSWERED = {
  capital: null,
  oceans: [],
  river: "",
  continent: "",
  round: "false",
  search: "",
  focused: "body",
  selection: "",
};

async function readPage(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const doc = content.document;
    return {
      capital: doc.querySelector('[name="capital"]:checked')?.value ?? null,
      oceans: ["pacific", "sahara", "atlantic"].filter(
        id => doc.getElementById(id).checked
      ),
      river: doc.getElementById("river").value,
      continent: doc.getElementById("continent").value,
      round: doc.getElementById("yes").getAttribute("aria-checked"),
      search: doc.querySelector('[type="search"]').value,
      focused: doc.activeElement.localName,
      selection: content.getSelection().toString(),
    };
  });
}

const ANSWERED = {
  capital: "paris",
  oceans: ["pacific", "atlantic"],
  river: "Nile",
  continent: "as",
  round: "true",
  search: "",
  focused: "body",
  selection: "",
};

add_setup(async function setup() {
  await window.gNativeChat.ready;
  const prefs = ["provider", "endpoint", "model"].map(
    name => `browser.nativeChat.${name}`
  );
  const saved = prefs.map(pref =>
    Services.prefs.prefHasUserValue(pref)
      ? Services.prefs.getStringPref(pref)
      : null
  );
  const boolPrefs = [
    "quadClick",
    "autoSelect",
    "selectOnHover",
    "showAnswerOverlay",
  ].map(name => `browser.nativeChat.${name}`);
  const savedBools = boolPrefs.map(pref =>
    Services.prefs.prefHasUserValue(pref)
      ? Services.prefs.getBoolPref(pref)
      : null
  );
  const extraPrefs = ["answerOpacity", "answerColor", "answerPosition"].map(
    name => `browser.nativeChat.${name}`
  );
  const savedExtras = extraPrefs.map(pref => {
    if (!Services.prefs.prefHasUserValue(pref)) {
      return null;
    }
    return Services.prefs.getPrefType(pref) === Services.prefs.PREF_INT
      ? Services.prefs.getIntPref(pref)
      : Services.prefs.getStringPref(pref);
  });
  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: true,
    selectOnHover: false,
    showAnswerOverlay: false,
  });
  NativeChatStore.saveAnswerOverlay({ opacity: 85, color: "" });
  NativeChatStore.saveAnswerPosition({ x: 0, y: 1 });
  const history = await NativeChatStore.loadHistory();
  const server = new HttpServer();
  server.registerPathHandler("/v1/chat/completions", (request, response) => {
    const stream = request.bodyInputStream;
    const body = JSON.parse(
      NetUtil.readInputStreamToString(stream, stream.available(), {
        charset: "UTF-8",
      })
    );
    requests.push(body);
    response.setHeader("Content-Type", "application/json");
    response.write(
      JSON.stringify({ choices: [{ message: { content: reply(body) } }] })
    );
  });
  server.start(-1);
  await NativeChatStore.saveSettings(
    {
      provider: "custom",
      endpoint: `http://localhost:${server.identity.primaryPort}/v1`,
      model: "test",
    },
    ""
  );
  registerCleanupFunction(async () => {
    await new Promise(resolve => server.stop(resolve));
    NativeChatStore.saveHistory(history);
    prefs.forEach((pref, index) => {
      if (saved[index] === null) {
        Services.prefs.clearUserPref(pref);
      } else {
        Services.prefs.setStringPref(pref, saved[index]);
      }
    });
    boolPrefs.forEach((pref, index) => {
      if (savedBools[index] === null) {
        Services.prefs.clearUserPref(pref);
      } else {
        Services.prefs.setBoolPref(pref, savedBools[index]);
      }
    });
    extraPrefs.forEach((pref, index) => {
      if (savedExtras[index] === null) {
        Services.prefs.clearUserPref(pref);
      } else if (typeof savedExtras[index] === "number") {
        Services.prefs.setIntPref(pref, savedExtras[index]);
      } else {
        Services.prefs.setStringPref(pref, savedExtras[index]);
      }
    });
    window.gNativeChat.hideAnswerOverlay();
    window.gNativeChat.close();
  });
});

add_task(async function test_screenshot_preview() {
  const chat = window.gNativeChat;
  chat.clear();
  requests = [];
  await BrowserTestUtils.withNewTab(PAGE_URL, async () => {
    await chat.send({ screenshot: true });
    is(requests.length, 1);
    is(chat.messages.at(-1).content, "B", "Alt+Q still only answers");
    const preview = chat.messages[0].preview;
    ok(preview.startsWith("data:image/jpeg;base64,"), "The capture is kept");
    const button = chat
      .element("messages")
      .querySelector(".native-chat-preview");
    is(button.querySelector("img").src, preview, "A preview is shown");
    Assert.lessOrEqual(
      button.querySelector("img").getBoundingClientRect().height,
      100,
      "The preview is small"
    );
    button.click();
    is(button.getAttribute("aria-expanded"), "true", "Clicking enlarges it");
    is(
      (await NativeChatStore.loadHistory())[0].preview,
      preview,
      "The preview is saved with the message"
    );
  });
  chat.clear();
});

add_task(async function test_shortcut_answers_and_selects() {
  const chat = window.gNativeChat;
  chat.clear();
  requests = [];
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      content.addEventListener(
        "keydown",
        event => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        true
      );
    });
    chat.close();
    browser.focus();
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 2);
    is(requests.length, 1);
    const content = requests[0].messages.at(-1).content;
    is(content[1].type, "image_url", "The labelled capture is sent");
    ok(
      !content[0].text.includes("Search the site") ||
        content[0].text.includes('text field "Search the site"'),
      "Other controls are listed but not chosen"
    );
    Assert.deepEqual(await readPage(browser), ANSWERED);
    ok(chat.element("panel").hidden, "The chat stays closed");
    is(Services.focus.focusedWindow, window, "The browser window keeps focus");
    const answer = chat.messages.at(-1).content;
    ok(answer.startsWith("Paris;"), "The answer is shown");
    ok(
      answer.includes("Selected on the page: Paris; Pacific; Atlantic; Yes"),
      `The chat lists what was selected: ${answer}`
    );
    ok(chat.messages[0].preview, "The question gets a preview");
  });
  chat.clear();
});

add_task(async function test_four_clicks_answer_and_select() {
  const chat = window.gNativeChat;
  chat.clear();
  chat.close();
  requests = [];
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    for (let count = 1; count <= 3; count++) {
      await BrowserTestUtils.synthesizeMouseAtCenter(
        "h1",
        { clickCount: count },
        browser
      );
    }
    await browser.browsingContext.currentWindowGlobal
      .getActor("NativeChatQuiz")
      .sendQuery("NativeChatQuiz:Choices");
    ok(!chat.abortController, "Three clicks do nothing");
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 4 },
      browser
    );
    await TestUtils.waitForCondition(() => chat.messages.length === 2);
    ok(chat.element("panel").hidden, "The chat stays closed");
    Assert.deepEqual(await readPage(browser), ANSWERED);
  });
  chat.clear();
});

add_task(async function test_on_hover_setting_checkbox() {
  const chat = window.gNativeChat;
  await chat.open();
  if (chat.element("settings").hidden) {
    await chat.toggleSettings();
  }
  const quadClick = chat.element("quad-click");
  const autoSelect = chat.element("auto-select");
  const checkbox = chat.element("select-on-hover");
  const showOverlay = chat.element("show-answer-overlay");
  const overlayControls = chat.element("answer-overlay-controls");
  const opacityInput = chat.element("answer-opacity");
  const colorInput = chat.element("answer-color");
  const colorReset = chat.element("answer-color-reset");
  const banner = chat.element("answer-banner");

  is(quadClick.checked, true, "4-tap trigger is on by default");
  is(autoSelect.checked, true, "Auto-select is on by default");
  is(checkbox.checked, false, "On hover is off by default");
  is(checkbox.disabled, false, "On hover is enabled when auto-select is on");
  is(showOverlay.checked, false, "Show answer on screen is off by default");
  ok(overlayControls.hidden, "Overlay appearance controls stay hidden");

  autoSelect.click();
  is(autoSelect.checked, false, "Auto-select can be disabled");
  is(checkbox.disabled, true, "On hover disables when auto-select is off");
  autoSelect.click();
  is(checkbox.disabled, false, "On hover re-enables with auto-select");

  checkbox.click();
  is(checkbox.checked, true, "Clicking enables On hover");
  is(
    NativeChatStore.getSelectOnHover(),
    true,
    "The preference updates immediately"
  );
  NativeChatStore.saveSelectOnHover(false);
  is(checkbox.checked, false, "External preference updates sync the checkbox");

  showOverlay.click();
  is(showOverlay.checked, true, "Show answer on screen turns on");
  ok(!overlayControls.hidden, "Overlay appearance controls become visible");
  await TestUtils.waitForCondition(
    () => !banner.hidden && banner.matches(":popover-open"),
    "Live preview banner appears when enabling Show answer on screen"
  );

  opacityInput.value = "40";
  opacityInput.dispatchEvent(new Event("input", { bubbles: true }));
  is(
    banner.style.getPropertyValue("--opacity-native-chat-answer"),
    "0.4",
    "Answer opacity updates the overlay immediately"
  );
  is(NativeChatStore.getAnswerOverlay().opacity, 40, "Answer opacity persists");

  colorInput.value = "#22cc88";
  colorInput.dispatchEvent(new Event("input", { bubbles: true }));
  is(
    banner.style.getPropertyValue("--color-native-chat-answer"),
    "#22cc88",
    "Answer color updates the overlay immediately"
  );
  is(colorReset.disabled, false, "Color reset enables for custom color");
  colorReset.click();
  is(
    banner.style.getPropertyValue("--color-native-chat-answer"),
    "",
    "Reset clears custom color back to theme default"
  );
  is(colorReset.disabled, true, "Color reset disables for default color");

  NativeChatStore.saveQuickAnswerSettings({ showAnswerOverlay: false });
  NativeChatStore.saveAnswerOverlay({ opacity: 85, color: "" });
  await chat.toggleSettings();
  ok(banner.hidden, "Closing Settings hides the preview banner");
  chat.close();
});

add_task(async function test_quad_click_within_2s_and_toggle() {
  const chat = window.gNativeChat;
  chat.clear();
  chat.close();
  requests = [];

  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    // Disabled: 4 clicks within 2 s must do nothing.
    NativeChatStore.saveQuickAnswerSettings({ quadClick: false });
    for (let i = 0; i < 4; i++) {
      await BrowserTestUtils.synthesizeMouseAtCenter(
        "h1",
        { clickCount: 1 },
        browser
      );
    }
    await browser.browsingContext.currentWindowGlobal
      .getActor("NativeChatQuiz")
      .sendQuery("NativeChatQuiz:Choices");
    is(requests.length, 0, "Four clicks do nothing when 4-tap is disabled");

    // Enabled: 2 clicks on labels must NOT double-count as 4 clicks.
    NativeChatStore.saveQuickAnswerSettings({ quadClick: true });
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "label.fancy:has(#pacific) span",
      { clickCount: 1 },
      browser
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "label.fancy:has(#atlantic) span",
      { clickCount: 1 },
      browser
    );
    await browser.browsingContext.currentWindowGlobal
      .getActor("NativeChatQuiz")
      .sendQuery("NativeChatQuiz:Choices");
    is(requests.length, 0, "Two label clicks do not trigger 4-tap");

    // Four separate single clicks spaced within 2 s across elements trigger it.
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 1 },
      browser
    );
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 120));
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "p",
      { clickCount: 1 },
      browser
    );
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 120));
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 1 },
      browser
    );
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 120));
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "p",
      { clickCount: 1 },
      browser
    );
    await TestUtils.waitForCondition(() => chat.messages.length === 2);
    is(requests.length, 1, "Four taps/clicks within 2 s trigger quick answer");
  });

  NativeChatStore.saveQuickAnswerSettings({ quadClick: true });
  chat.clear();
});

add_task(async function test_answer_overlay_only_drag_and_dismiss() {
  const chat = window.gNativeChat;
  chat.clear();
  chat.close();
  requests = [];
  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: false,
    selectOnHover: false,
    showAnswerOverlay: true,
  });
  NativeChatStore.saveAnswerPosition({ x: 0, y: 1 });
  NativeChatStore.saveAnswerOverlay({ opacity: 70, color: "#1177aa" });

  const banner = chat.element("answer-banner");
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    browser.focus();
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 2);

    is(requests.length, 1);
    is(
      requests[0].messages[0].content,
      QUICK_ANSWER_SYSTEM_PROMPT,
      "Auto-select off uses concise quick-answer prompt without control labels"
    );
    Assert.deepEqual(
      await readPage(browser),
      UNANSWERED,
      "Page controls are untouched when auto-select is off"
    );
    ok(!banner.hidden && banner.matches(":popover-open"), "Banner is visible");
    is(
      chat.element("answer-text").textContent,
      "Paris",
      "Banner displays the short answer"
    );

    // Positioned in bottom-left corner of tabbox.
    const tabbox = document
      .getElementById("tabbrowser-tabbox")
      .getBoundingClientRect();
    const initialRect = banner.getBoundingClientRect();
    Assert.lessOrEqual(
      Math.abs(initialRect.left - (tabbox.left + 12)),
      4,
      "Banner starts on the left"
    );
    Assert.lessOrEqual(
      Math.abs(initialRect.bottom - (tabbox.bottom - 12)),
      4,
      "Banner starts at the bottom"
    );

    // Drag banner up and right; it must move, persist, and NOT dismiss.
    const startX = initialRect.left + initialRect.width / 2;
    const startY = initialRect.top + initialRect.height / 2;
    banner.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: startX,
        clientY: startY,
      })
    );
    banner.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: startX + 120,
        clientY: startY - 80,
      })
    );
    banner.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        button: 0,
        pointerId: 1,
        clientX: startX + 120,
        clientY: startY - 80,
      })
    );
    banner.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        button: 0,
        detail: 1,
      })
    );
    ok(!banner.hidden, "Dragging the banner does not dismiss it");
    const draggedRect = banner.getBoundingClientRect();
    Assert.greater(
      draggedRect.left,
      initialRect.left + 80,
      "Banner moved right"
    );
    Assert.less(draggedRect.top, initialRect.top - 40, "Banner moved up");
    const savedPos = NativeChatStore.getAnswerPosition();
    Assert.greater(savedPos.x, 0, "Dragged x position persisted");
    Assert.less(savedPos.y, 1, "Dragged y position persisted");

    // Clicking once on the web page dismisses the banner.
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 1 },
      browser
    );
    await TestUtils.waitForCondition(
      () => banner.hidden && !banner.matches(":popover-open"),
      "Clicking once on the page hides the banner"
    );

    // Re-triggering shows it at the persisted position, and clicking banner hides it.
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 4);
    ok(!banner.hidden, "Banner reappears on next quick answer");
    Assert.lessOrEqual(
      Math.abs(banner.getBoundingClientRect().left - draggedRect.left),
      4,
      "Banner reappears at persisted horizontal position"
    );
    banner.click();
    ok(banner.hidden, "Clicking the banner without dragging hides it");
  });

  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: true,
    selectOnHover: false,
    showAnswerOverlay: false,
  });
  NativeChatStore.saveAnswerPosition({ x: 0, y: 1 });
  NativeChatStore.saveAnswerOverlay({ opacity: 85, color: "" });
  chat.clear();
});

add_task(async function test_combined_overlay_and_auto_select_modes() {
  const chat = window.gNativeChat;
  const banner = chat.element("answer-banner");
  chat.clear();
  chat.close();
  requests = [];

  // Mode A: BOTH instant auto-select AND on-screen overlay.
  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: true,
    selectOnHover: false,
    showAnswerOverlay: true,
  });
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    browser.focus();
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 2);

    Assert.deepEqual(
      await readPage(browser),
      ANSWERED,
      "Instant auto-select still selects all answers"
    );
    ok(
      !banner.hidden && banner.matches(":popover-open"),
      "Banner stays visible after programmatic auto-select clicks"
    );
    ok(
      chat.element("answer-text").textContent.startsWith("Paris;"),
      "Banner shows the parsed short answer"
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 1 },
      browser
    );
    await TestUtils.waitForCondition(
      () => banner.hidden,
      "Single page click dismisses banner in combined instant mode"
    );
  });

  // Mode B: BOTH hover auto-select (0.5 s) AND on-screen overlay via 4 taps in 2 s.
  chat.clear();
  requests = [];
  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: true,
    selectOnHover: true,
    showAnswerOverlay: true,
  });
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    await hoverElement(browser, "h1");
    for (let i = 0; i < 4; i++) {
      await BrowserTestUtils.synthesizeMouseAtCenter(
        "h1",
        { clickCount: 1 },
        browser
      );
    }
    await TestUtils.waitForCondition(() => chat.messages.length === 2);

    Assert.deepEqual(
      await readPage(browser),
      UNANSWERED,
      "Controls wait for hover while banner is already shown"
    );
    ok(!banner.hidden, "Banner is visible immediately after 4-tap trigger");

    // Hover Paris and leave; Paris checks after 0.5 s without dismissing banner.
    await hoverElement(browser, 'input[value="paris"]');
    await hoverElement(browser, "h1");
    await TestUtils.waitForCondition(
      async () => (await readPage(browser)).capital === "paris",
      "Paris selects asynchronously after hover"
    );
    ok(
      !banner.hidden,
      "Hover auto-select programmatic click does not dismiss the banner"
    );

    // Clicking once on screen dismisses the banner; remaining hover items still work!
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "h1",
      { clickCount: 1 },
      browser
    );
    await TestUtils.waitForCondition(
      () => banner.hidden,
      "Clicking once dismisses the banner"
    );
    await hoverElement(browser, "#river");
    await hoverElement(browser, "h1");
    await TestUtils.waitForCondition(
      async () => (await readPage(browser)).river === "Nile",
      "Dismissing banner does not cancel remaining hover-armed answers"
    );
  });

  NativeChatStore.saveQuickAnswerSettings({
    quadClick: true,
    autoSelect: true,
    selectOnHover: false,
    showAnswerOverlay: false,
  });
  chat.clear();
});

add_task(async function test_on_hover_select_and_leave_async() {
  const chat = window.gNativeChat;
  chat.clear();
  requests = [];
  NativeChatStore.saveSelectOnHover(true);

  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      for (const type of ["pointermove", "mousemove", "mouseover"]) {
        content.addEventListener(
          type,
          event => event.stopImmediatePropagation(),
          true
        );
      }
    });
    chat.close();
    await hoverElement(browser, "h1");
    browser.focus();
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 2);

    ok(chat.element("panel").hidden, "The chat stays closed");
    ok(
      chat.messages
        .at(-1)
        .content.includes(
          "Ready to select on hover: Paris; Pacific; Atlantic; Yes"
        ),
      `The chat lists queued hover answers: ${chat.messages.at(-1).content}`
    );

    // Hovering wrong options must never check them or trigger correct ones.
    await hoverElement(browser, 'input[value="berlin"]');
    await hoverElement(browser, 'input[value="rome"]');
    await hoverElement(browser, "#sahara");
    await hoverElement(browser, "#no");
    await hoverElement(browser, '[type="search"]');
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 650));
    Assert.deepEqual(
      await readPage(browser),
      UNANSWERED,
      "Wrong options and unhovered answers stay untouched"
    );

    // Hover Paris briefly and leave before 0.5 s; it must not select early,
    // then must complete asynchronously after 0.5 s.
    await hoverElement(browser, 'input[value="paris"]');
    await hoverElement(browser, "h1");
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 150));
    is(
      (await readPage(browser)).capital,
      null,
      "Paris is not selected before 0.5 s"
    );
    await TestUtils.waitForCondition(
      async () => (await readPage(browser)).capital === "paris",
      "Paris is selected asynchronously after leaving"
    );

    // Rapidly sweep across the remaining controls (including a wrong checkbox)
    // and leave before 0.5 s; every correct control must finish asynchronously.
    await hoverElement(browser, "label.fancy:has(#pacific) span");
    await hoverElement(browser, "label.fancy:has(#sahara) span");
    await hoverElement(browser, "label.fancy:has(#atlantic) span");
    await hoverElement(browser, "#river");
    await hoverElement(browser, "#continent");
    await hoverElement(browser, "#yes");
    await hoverElement(browser, "h1");

    await TestUtils.waitForCondition(async () => {
      const state = await readPage(browser);
      return (
        state.oceans.length === 2 &&
        state.river === "Nile" &&
        state.continent === "as" &&
        state.round === "true"
      );
    }, "All remaining controls complete asynchronously after hover");

    Assert.deepEqual(await readPage(browser), ANSWERED);
  });

  NativeChatStore.saveSelectOnHover(false);
  chat.clear();
});

add_task(async function test_on_hover_already_hovered_and_manual_click_safe() {
  const chat = window.gNativeChat;
  chat.clear();
  requests = [];
  NativeChatStore.saveSelectOnHover(true);

  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    chat.close();
    // Pointer already rests on Paris before Alt+Shift+Q runs.
    await hoverElement(browser, 'input[value="paris"]');
    browser.focus();
    EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
    await TestUtils.waitForCondition(() => chat.messages.length === 2);

    // Move away immediately; Paris was already hovered when armed.
    await hoverElement(browser, "h1");
    await TestUtils.waitForCondition(
      async () => (await readPage(browser)).capital === "paris",
      "Already-hovered control starts its timer immediately"
    );

    // Hover Pacific and manually click it before 0.5 s; timer must not uncheck it.
    await hoverElement(browser, "label.fancy:has(#pacific) span");
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "label.fancy:has(#pacific) span",
      {},
      browser
    );
    await hoverElement(browser, "h1");
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 650));
    Assert.deepEqual(
      (await readPage(browser)).oceans,
      ["pacific"],
      "Manually checked checkbox is not unchecked when the hover timer fires"
    );
  });

  NativeChatStore.saveSelectOnHover(false);
  chat.clear();
});

add_task(async function test_on_hover_retrigger_conflict_and_moodle_row() {
  const chat = window.gNativeChat;
  chat.clear();
  requests = [];
  NativeChatStore.saveSelectOnHover(true);

  try {
    // 1. Re-triggering Alt+Shift+Q with a different radio cancels the conflicting
    // in-flight hover timer so the old answer never overwrites the new one.
    await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
      chat.close();
      await hoverElement(browser, "h1");
      customReply = body => {
        const prompt = body.messages.at(-1).content[0].text;
        return JSON.stringify({
          answer: "Paris",
          select: [idOf(prompt, 'option "Paris"')],
        });
      };
      browser.focus();
      EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
      await TestUtils.waitForCondition(() => chat.messages.length === 2);

      // Hover Paris to start its 500ms timer, then immediately re-run with Rome.
      await hoverElement(browser, 'input[value="paris"]');
      await hoverElement(browser, "h1");
      customReply = body => {
        const prompt = body.messages.at(-1).content[0].text;
        return JSON.stringify({
          answer: "Rome",
          select: [idOf(prompt, 'option "Rome"')],
        });
      };
      EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
      await TestUtils.waitForCondition(() => chat.messages.length === 4);

      await hoverElement(browser, 'input[value="rome"]');
      await hoverElement(browser, "h1");
      await TestUtils.waitForCondition(
        async () => (await readPage(browser)).capital === "rome",
        "New answer Rome is selected"
      );
      // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
      await new Promise(resolve => setTimeout(resolve, 650));
      is(
        (await readPage(browser)).capital,
        "rome",
        "Cancelled Paris timer never overwrites Rome"
      );
    });

    // 2. Moodle-style aria-labelledby answer rows trigger when hovering the text.
    const moodleUrl =
      "https://example.com/browser/browser/components/nativechat/tests/browser/file_select.html";
    await BrowserTestUtils.withNewTab(moodleUrl, async browser => {
      await SpecialPowers.spawn(browser, [], () => {
        content.document.body.innerHTML = `
          <h1 id="qtitle">Capital of Australia</h1>
          <div class="answer">
            <div class="r0" id="row0">
              <input type="radio" name="q1:2_answer" value="0" id="q1_0" aria-labelledby="q1_0_label">
              <div id="q1_0_label" style="display:inline-block;padding:8px 40px;">a. Melbourne</div>
            </div>
            <div class="r1" id="row1">
              <input type="radio" name="q1:2_answer" value="1" id="q1_1" aria-labelledby="q1_1_label">
              <div id="q1_1_label" style="display:inline-block;padding:8px 40px;">b. Canberra</div>
            </div>
          </div>
        `;
      });
      chat.clear();
      chat.close();
      await hoverElement(browser, "#qtitle");
      customReply = body => {
        const prompt = body.messages.at(-1).content[0].text;
        return JSON.stringify({
          answer: "Canberra",
          select: [idOf(prompt, 'option "b. Canberra"')],
        });
      };
      browser.focus();
      EventUtils.synthesizeKey("Q", { altKey: true, shiftKey: true });
      await TestUtils.waitForCondition(() => chat.messages.length === 2);

      // Hover wrong Moodle label first; nothing happens.
      await hoverElement(browser, "#q1_0_label");
      // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
      await new Promise(resolve => setTimeout(resolve, 600));
      is(
        await SpecialPowers.spawn(
          browser,
          [],
          () =>
            content.document.querySelector('[name="q1:2_answer"]:checked')
              ?.value ?? null
        ),
        null,
        "Hovering wrong Moodle row does nothing"
      );

      // Hover correct Moodle label text (not the tiny radio dot) and leave.
      await hoverElement(browser, "#q1_1_label");
      await hoverElement(browser, "#qtitle");
      await TestUtils.waitForCondition(
        async () =>
          (await SpecialPowers.spawn(
            browser,
            [],
            () =>
              content.document.querySelector('[name="q1:2_answer"]:checked')
                ?.value ?? null
          )) === "1",
        "Hovering Moodle aria-labelledby text selects the radio after 0.5 s"
      );
    });
  } finally {
    customReply = null;
    NativeChatStore.saveSelectOnHover(false);
    chat.clear();
  }
});
