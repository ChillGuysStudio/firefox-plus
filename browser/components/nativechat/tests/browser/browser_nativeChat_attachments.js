/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const { NativeChatStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs"
);
const { MAX_ATTACHMENT_SIZE } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatAttachments.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const MockFilePicker = SpecialPowers.MockFilePicker;
const RESTRICTED_URL =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "file_restricted.html";
const ATTACHMENT_DIR = PathUtils.join(
  PathUtils.profileDir,
  "native-chat-attachments"
);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

let server;
let requests = [];

function file(name, type, bytes) {
  return { name, type, size: bytes.byteLength, read: async () => bytes };
}

function textFile(name, text) {
  return file(name, "text/plain", new TextEncoder().encode(text));
}

function pendingNames(chat) {
  return Array.from(
    chat.element("attachments").querySelectorAll("li span"),
    span => span.textContent
  );
}

async function sendMessage(chat, text) {
  const count = requests.length;
  chat.element("input").value = text;
  await chat.send();
  is(requests.length, count + 1, `"${text}" reaches the provider`);
  return requests.at(-1);
}

async function withChatWindow(options, task) {
  const win = await BrowserTestUtils.openNewBrowserWindow(options);
  try {
    await TestUtils.waitForCondition(() => win.gNativeChat);
    await win.gNativeChat.ready;
    await task(win, win.gNativeChat);
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
}

add_setup(async function setup() {
  await window.gNativeChat.ready;
  await SpecialPowers.pushPrefEnv({
    set: [["browser.nativeChat.buttonOpacity", 60]],
  });
  const prefs = ["provider", "endpoint", "model", "position"].map(
    name => `browser.nativeChat.${name}`
  );
  const saved = prefs.map(pref =>
    Services.prefs.prefHasUserValue(pref)
      ? Services.prefs.getStringPref(pref)
      : null
  );
  const history = await NativeChatStore.loadHistory();
  server = new HttpServer();
  server.registerPathHandler("/v1/chat/completions", (request, response) => {
    const stream = request.bodyInputStream;
    requests.push(
      JSON.parse(
        NetUtil.readInputStreamToString(stream, stream.available(), {
          charset: "UTF-8",
        })
      )
    );
    response.setHeader("Content-Type", "application/json");
    response.write(
      JSON.stringify({ choices: [{ message: { content: "Got it" } }] })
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
    window.gNativeChat.clear();
    window.gNativeChat.close();
  });
});

add_task(async function test_files_stay_until_reset() {
  await withChatWindow({}, async (win, chat) => {
    await chat.open();
    chat.clear();
    requests = [];

    await chat.addFiles([
      textFile("notes.txt", "The exam is on Friday."),
      file("photo.png", "", PNG),
      file("talk.mp3", "audio/mpeg", new Uint8Array([0xff, 0xfb, 0x90, 0])),
    ]);
    Assert.deepEqual(pendingNames(chat), [
      "notes.txt",
      "photo.png",
      "talk.mp3",
    ]);
    chat.element("attachments").querySelectorAll("li button")[2].click();
    Assert.deepEqual(
      pendingNames(chat),
      ["notes.txt", "photo.png"],
      "A file can be removed before sending"
    );

    const dropped = new win.DataTransfer();
    dropped.items.add(
      new win.File(["# Chapter 3\nCells divide."], "chapter.md", {
        type: "text/markdown",
      })
    );
    const drop = new win.DragEvent("drop", {
      dataTransfer: dropped,
      bubbles: true,
      cancelable: true,
    });
    chat.element("messages").dispatchEvent(drop);
    ok(drop.defaultPrevented, "Dropping files on the chat is handled");
    await TestUtils.waitForCondition(() => pendingNames(chat).length === 3);

    const pasted = new win.DataTransfer();
    pasted.items.add(new win.File(["x,y\n1,2"], "data.csv", { type: "" }));
    const paste = new win.ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(paste, "clipboardData", { value: pasted });
    chat.element("input").dispatchEvent(paste);
    ok(paste.defaultPrevented, "Pasting files is handled");
    await TestUtils.waitForCondition(() => pendingNames(chat).length === 4);

    const local = PathUtils.join(PathUtils.tempDir, "native-chat-slides.pdf");
    await IOUtils.writeUTF8(local, "%PDF-1.7\n%test\n");
    MockFilePicker.init(win.browsingContext);
    const picked = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    picked.initWithPath(local);
    MockFilePicker.setFiles([picked]);
    MockFilePicker.returnValue = MockFilePicker.returnOK;
    chat.element("attach").click();
    await TestUtils.waitForCondition(() => pendingNames(chat).length === 5);
    MockFilePicker.cleanup();
    await IOUtils.remove(local);
    Assert.deepEqual(pendingNames(chat), [
      "notes.txt",
      "photo.png",
      "chapter.md",
      "data.csv",
      "native-chat-slides.pdf",
    ]);

    const first = await sendMessage(chat, "What do these say?");
    const content = first.messages[1].content;
    ok(content[0].text.startsWith("What do these say?"));
    for (const expected of [
      "The exam is on Friday.",
      "Cells divide.",
      "x,y\n1,2",
      '<file name="native-chat-slides.pdf" type="application/pdf">',
    ]) {
      ok(
        content[0].text.includes(expected),
        `The request includes ${expected}`
      );
    }
    is(content[1].type, "image_url", "The picture is sent as an image");
    ok(chat.element("attachments").hidden, "The composer is empty again");
    const shown = chat.element("messages").querySelector("article li span");
    is(shown.textContent, "notes.txt", "The message lists its files");

    const history = await NativeChatStore.loadHistory();
    is(history[0].attachments.length, 5, "History keeps the files");
    for (const { id } of history[0].attachments) {
      ok(
        await IOUtils.exists(PathUtils.join(ATTACHMENT_DIR, id)),
        "Each file is saved in the profile"
      );
    }

    const second = await sendMessage(chat, "When is the exam?");
    Assert.deepEqual(
      second.messages[1].content,
      content,
      "The files are sent again with the next message"
    );
    is(second.messages.at(-1).content, "When is the exam?");

    await withChatWindow({}, async (otherWin, otherChat) => {
      await TestUtils.waitForCondition(() => otherChat.messages.length === 4);
      is(
        otherChat.messages[0].attachments.length,
        5,
        "Other windows share the files"
      );
    });

    await SimpleTest.promiseFocus(win);
    EventUtils.synthesizeKey("R", { altKey: true, shiftKey: true }, win);
    is(chat.messages.length, 4, "Alt+Shift+R does not reset the chat");

    await chat.addFiles([textFile("draft.txt", "unsent")]);
    EventUtils.synthesizeKey("r", { altKey: true }, win);
    await TestUtils.waitForCondition(() => !chat.messages.length);
    is(
      chat.element("status").getAttribute("data-l10n-id"),
      "native-chat-reset-done"
    );
    ok(chat.element("attachments").hidden, "Alt+R also drops unsent files");
    Assert.deepEqual(await NativeChatStore.loadHistory(), []);
    await TestUtils.waitForCondition(
      async () => !(await IOUtils.exists(ATTACHMENT_DIR)),
      "Alt+R deletes the saved files"
    );

    const third = await sendMessage(chat, "Anything attached?");
    is(third.messages.length, 2, "The model no longer gets the files");
    is(third.messages[1].content, "Anything attached?");

    await BrowserTestUtils.loadURIString({
      browser: win.gBrowser.selectedBrowser,
      uriString: RESTRICTED_URL,
    });
    await SpecialPowers.spawn(win.gBrowser.selectedBrowser, [], () => {
      content.addEventListener(
        "keydown",
        event => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        true
      );
    });
    win.gBrowser.selectedBrowser.focus();
    EventUtils.synthesizeKey("r", { altKey: true }, win);
    await TestUtils.waitForCondition(
      () => !chat.messages.length,
      "Alt+R works while a page has focus and blocks keys"
    );
  });
});

add_task(async function test_private_window_and_limits() {
  await withChatWindow({ private: true }, async (win, chat) => {
    await chat.open();
    requests = [];
    await chat.addFiles([
      file("huge.bin", "", { byteLength: MAX_ATTACHMENT_SIZE + 1 }),
    ]);
    is(
      chat.element("status").getAttribute("data-l10n-id"),
      "native-chat-attachment-too-large"
    );
    ok(chat.element("attachments").hidden, "Too large files are refused");

    await chat.addFiles([textFile("secret.txt", "private notes")]);
    chat.element("input").value = "";
    await chat.send();
    is(requests.length, 1, "Files can be sent without text");
    ok(requests[0].messages[1].content.includes("private notes"));
    is(chat.messages[0].content, "", "The message has only its file");

    const second = await sendMessage(chat, "Again");
    ok(
      second.messages[1].content.includes("private notes"),
      "Private windows keep files in the conversation"
    );
    ok(
      !(await IOUtils.exists(ATTACHMENT_DIR)),
      "Private windows never save files"
    );
    Assert.deepEqual(
      await NativeChatStore.loadHistory(),
      [],
      "Private messages stay out of the shared history"
    );
  });
});
