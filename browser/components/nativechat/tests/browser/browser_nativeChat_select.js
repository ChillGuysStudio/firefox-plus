/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const { NativeChatStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs"
);
const { SELECT_SYSTEM_PROMPT } = ChromeUtils.importESModule(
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

function idOf(prompt, line) {
  const match = prompt.match(new RegExp(`(F\\d+): ${line}`));
  ok(match, `The prompt lists ${line}`);
  return match?.[1];
}

function reply(body) {
  const system = body.messages[0].content;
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
