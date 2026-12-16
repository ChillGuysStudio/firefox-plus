/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

const { NativeChatStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs"
);
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com"
);
const QUIZ_URL = TEST_ROOT + "file_quiz.html";
const RESTRICTED_URL = TEST_ROOT + "file_restricted.html";

const REPLIES = {
  1: ['{"answers":{"F1":"q"}}', 'Sure.\n```json\n{"answers":{"F1":"c"}}\n```'],
  2: ['{"answers":{"F1":["c","d"]}}'],
  3: ['{"answers":{"F1":"a"}}'],
  4: ['{"answers":{"F1":"Au"}}'],
  5: ['{"answers":{"F1":42}}'],
  6: [
    '{"answers":{"F1":"Weather is short-term.\\nClimate is the long-term average."}}',
  ],
  7: ['{"answers":{"F1":"b","F2":"a"}}'],
  8: ['{"answers":{"F1":"a"}}'],
  9: ['{"answers":{"F1":"b","F2":"a"}}'],
  10: ['{"answers":{"F1":"Rome","F2":"b","F3":"a"}}'],
  11: ['{"answers":{"F1":["c","b","a"]}}'],
  12: ['{"answers":{"F1":"a"}}'],
  13: ['{"answers":{"F1":[[320,210]]}}'],
  14: ['{"answers":{"F1":"Line one\\nLine <two> & more"}}'],
};

async function withChatWindow(task) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    await TestUtils.waitForCondition(() => win.gNativeChat);
    await win.gNativeChat.ready;
    await task(win, win.gNativeChat);
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
}

function startProvider() {
  const server = new HttpServer();
  const provider = { server, received: [], failing: new Set(), replies: {} };
  for (const [number, replies] of Object.entries(REPLIES)) {
    provider.replies[number] = [...replies];
  }
  server.registerPathHandler("/v1/chat/completions", (request, response) => {
    const body = JSON.parse(
      NetUtil.readInputStreamToString(
        request.bodyInputStream,
        request.bodyInputStream.available(),
        { charset: "UTF-8" }
      )
    );
    const content = body.messages.at(-1).content;
    const prompt = typeof content === "string" ? content : content[0].text;
    const number = prompt.match(/^Question (\d+)/)?.[1];
    provider.received.push({ number, prompt, body });
    const replies = provider.replies[number] ?? ["I do not know."];
    let reply = replies.length > 1 ? replies.shift() : replies[0];
    if (provider.failing.has(number)) {
      reply = "I am not sure.";
    }
    response.setHeader("Content-Type", "application/json");
    response.write(
      JSON.stringify({ choices: [{ message: { content: reply } }] })
    );
  });
  server.start(-1);
  return provider;
}

const plain = text => text.replace(/[\u2068\u2069]/g, "");

add_setup(async function setup() {
  await window.gNativeChat.ready;
  const settings = Object.fromEntries(
    ["provider", "endpoint", "model"].map(name => {
      const pref = `browser.nativeChat.${name}`;
      return [
        pref,
        Services.prefs.prefHasUserValue(pref)
          ? Services.prefs.getStringPref(pref)
          : null,
      ];
    })
  );
  const history = await NativeChatStore.loadHistory();
  registerCleanupFunction(async () => {
    NativeChatStore.saveHistory(history);
    for (const [name, value] of Object.entries(settings)) {
      if (value === null) {
        Services.prefs.clearUserPref(name);
      } else {
        Services.prefs.setStringPref(name, value);
      }
    }
  });
});

add_task(async function test_autofill_every_question_type() {
  const provider = startProvider();
  try {
    await NativeChatStore.saveSettings(
      {
        provider: "custom",
        endpoint: `http://localhost:${provider.server.identity.primaryPort}/v1`,
        model: "quiz-test",
      },
      ""
    );
    await withChatWindow(async (win, chat) => {
      const browser = win.gBrowser.selectedBrowser;
      await BrowserTestUtils.loadURIString({ browser, uriString: QUIZ_URL });
      await SpecialPowers.spawn(browser, [], async () => {
        await Promise.all(
          [...content.document.images].map(image => image.decode())
        );
        const frame = content.document.querySelector("iframe");
        await ContentTaskUtils.waitForCondition(
          () => frame.contentDocument?.body?.isContentEditable,
          "The editor frame is ready"
        );
      });
      await chat.open();
      chat.clear();
      await chat.autofill();

      const status = chat.element("status");
      is(
        status.getAttribute("data-l10n-id"),
        "native-chat-autofill-done",
        "Every question was answered"
      );
      ok(!status.hasAttribute("data-error"), "The status is not an error");
      ok(!chat.abortController, "Autofill finished");

      const numbers = provider.received.map(request => request.number);
      Assert.deepEqual(
        [...new Set(numbers)].sort((a, b) => a - b),
        Object.keys(REPLIES),
        "Only questions with editable answers are sent"
      );
      is(
        numbers.filter(number => number === "1").length,
        2,
        "An unusable reply is retried once"
      );
      is(provider.received.length, 15, "One request per question and retry");
      ok(
        provider.received
          .find(
            request =>
              request.number === "1" &&
              request.prompt.includes("Your previous reply")
          )
          ?.prompt.includes("F1: "),
        "The retry explains which field was wrong"
      );
      for (const { body, number } of provider.received) {
        is(body.messages.length, 2, `Question ${number} is asked on its own`);
        is(body.messages[0].role, "system", "A system prompt is sent");
        ok(
          body.messages[0].content.includes('{"answers"'),
          "The system prompt asks for JSON answers"
        );
      }
      const prompt = number =>
        provider.received.find(request => request.number === number).prompt;
      for (const [number, expected] of [
        ["1", "  c. Canberra"],
        ["1", "F1: choice, pick one"],
        ["2", "F1: choices, pick every correct option"],
        ["3", "  a. True"],
        ["5", "F1: text, a number"],
        ["5", "What is 6 × 7?"],
        ["7", 'F1: select for "France"'],
        ["7", "  b. Paris"],
        ["8", "The largest planet is [F1]"],
        [
          "9",
          "The [F1] flows through Egypt and the [F2] flows through Vienna.",
        ],
        ["9", "    b. Nile"],
        ["10", "The capital of Italy is [F1]"],
        ["10", "Two plus two equals [F2]"],
        ["10", "  a. Mercury"],
        ["11", "  c. Magna Carta"],
        ["12", "F1: drop, the zone labelled F1 on the image"],
        ["12", "[picture with the drop zones F1]"],
        [
          "13",
          'F1: points, exactly 1 marker labelled "OU" on the image (600 x 400 pixels)',
        ],
        ["13", "A coordinate grid"],
        ["14", "F1: essay"],
      ]) {
        ok(
          prompt(number).includes(expected),
          `Question ${number} prompt includes ${expected}`
        );
      }
      ok(
        !prompt("1").includes("Clear my choice"),
        "Hidden controls are left out"
      );
      ok(
        !prompt("9").includes("Danube flows"),
        "Draggable items stay out of the question text"
      );
      for (const { body, number } of provider.received) {
        const content = body.messages[1].content;
        const hasImage =
          Array.isArray(content) &&
          content.some(part => part.type === "image_url");
        is(
          hasImage,
          number === "12" || number === "13",
          `Question ${number} ${hasImage ? "has" : "has no"} picture`
        );
        if (hasImage) {
          ok(
            content[1].image_url.url.startsWith("data:image/png;base64,iVBOR"),
            "The question picture is a PNG"
          );
        }
      }

      const summary = plain(chat.messages.at(-1).content);
      is(chat.messages.at(-1).role, "assistant", "A summary is added");
      for (const line of [
        "Question 1: Canberra",
        "Question 2: 2, 11",
        "Question 5: 42",
        "Question 7: France → Paris; Canada → Ottawa",
        "Question 9: Nile; Danube",
        "Question 11: Magna Carta → French Revolution → Moon landing",
        "Question 12: Volcano",
        "Question 13: OU (320, 210)",
      ]) {
        ok(summary.includes(line), `The summary includes ${line}`);
      }

      await SpecialPowers.spawn(browser, [], async () => {
        const doc = content.document;
        const value = name =>
          doc.querySelector(`[name="${name}"]:not([type="hidden"])`)?.value ??
          doc.querySelector(`[name="${name}"]`).value;
        const checked = name =>
          [...doc.querySelectorAll(`input[name="${name}"]:checked`)].map(
            input => input.value
          );
        Assert.deepEqual(checked("q1:1_answer"), ["2"], "Canberra is picked");
        for (const [index, expected] of [false, false, true, true].entries()) {
          is(
            doc.getElementById(`q1:2_choice${index}`).checked,
            expected,
            `Prime choice ${index} is ${expected ? "" : "not "}checked`
          );
        }
        Assert.deepEqual(checked("q1:3_answer"), ["1"], "True is picked");
        is(value("q1:4_answer"), "Au", "Short answer is typed");
        is(value("q1:5_answer"), "42", "Number is typed");
        is(
          value("q1:6_answer"),
          "Weather is short-term.\nClimate is the long-term average.",
          "Essay is typed"
        );
        is(value("q1:7_sub0"), "2", "France matches Paris");
        is(value("q1:7_sub1"), "1", "Canada matches Ottawa");
        is(value("q1:8_p1"), "1", "Jupiter fills the gap");

        const ddwtos = doc.getElementById("question-1-9");
        is(value("q1:9_p1"), "2", "Nile is dropped into the first gap");
        is(value("q1:9_p2"), "1", "Danube is dropped into the second gap");
        is(
          ddwtos.querySelector(".place1").textContent,
          "Nile",
          "The page shows the dropped item"
        );
        is(
          ddwtos.dataset.presses,
          "2",
          "Items are cycled with the keyboard, in the shorter direction"
        );

        is(value("q1:10_sub1_answer"), "Rome", "Cloze text is typed");
        is(value("q1:10_sub2_answer"), "1", "Cloze dropdown is picked");
        Assert.deepEqual(
          checked("q1:10_sub3_answer"),
          ["0"],
          "Cloze choice is picked"
        );

        const list = doc.querySelector(".sortablelist");
        Assert.deepEqual(
          [...list.children].map(item => item.id),
          [
            "ordering_item_carta",
            "ordering_item_revolution",
            "ordering_item_moon",
          ],
          "Items are reordered"
        );
        is(
          value("q1:11_response_11"),
          "ordering_item_carta,ordering_item_revolution,ordering_item_moon",
          "The order is saved"
        );
        Assert.greater(
          Number(list.dataset.moves),
          0,
          "The page's move buttons are used"
        );

        is(value("q1:12_p1"), "1", "The label is dropped onto the zone");

        const markers = doc.getElementById("question-1-13");
        is(markers.dataset.drags, "1", "The marker is dragged with the mouse");
        const [x, y] = markers.dataset.dropped.split(",").map(Number);
        ok(
          Math.abs(x - 320) <= 3 && Math.abs(y - 210) <= 3,
          `The marker is dropped on the dot (${x}, ${y})`
        );
        is(
          value("q1:13_c1"),
          markers.dataset.dropped,
          "The page saved the drop"
        );
        ok(
          markers.querySelector(".droparea .marker"),
          "The page shows the placed marker"
        );

        const editor = doc.querySelector("iframe").contentDocument.body;
        is(
          editor.innerHTML,
          "<p>Line one</p><p>Line &lt;two&gt; &amp; more</p>",
          "Rich text editor content is written"
        );
        is(
          doc.getElementById("q1:14_answer_id").value,
          "<p>Line one</p><p>Line &lt;two&gt; &amp; more</p>",
          "The editor's textarea is kept in sync"
        );

        Assert.deepEqual(
          checked("q1:15_answer"),
          ["0"],
          "Finished questions are untouched"
        );

        const changed = content.wrappedJSObject.changed;
        for (const name of [
          "q1:4_answer",
          "q1:7_sub0",
          "q1:8_p1",
          "q1:1_answer",
        ]) {
          ok(changed.has(name), `${name} reports a change to the page`);
        }
      });

      provider.received.length = 0;
      provider.failing.add("4");
      chat.close();
      await SimpleTest.promiseFocus(browser);
      EventUtils.synthesizeKey("a", { altKey: true }, win);
      await TestUtils.waitForCondition(
        () => provider.received.length >= 15 && !chat.abortController,
        "Alt+A answers the quiz again"
      );
      ok(!chat.element("panel").hidden, "Autofill opens the chat");
      is(
        status.getAttribute("data-l10n-id"),
        "native-chat-autofill-partial",
        "A question without a usable answer is reported"
      );
      ok(status.hasAttribute("data-error"), "Partial autofill is an error");
      const partial = plain(chat.messages.at(-1).content);
      ok(
        partial.includes("Question 4: no answer could be filled in"),
        "The summary names the unanswered question"
      );
      ok(
        partial.includes("Question 13: OU (320, 210)"),
        "Answering again keeps the other answers"
      );
      await SpecialPowers.spawn(browser, [], () => {
        const markers = content.document.getElementById("question-1-13");
        is(
          markers.dataset.drags,
          "2",
          "A placed marker is sent home and dragged again"
        );
        is(
          markers.querySelectorAll(".droparea .marker").length,
          1,
          "Only one marker is placed"
        );
        is(
          content.document.querySelector('[name="q1:13_c1"]').value.split(";")
            .length,
          1,
          "Only one position is saved"
        );
      });
    });
  } finally {
    await new Promise(resolve => provider.server.stop(resolve));
  }
});

add_task(async function test_autofill_without_questions() {
  const provider = startProvider();
  try {
    await NativeChatStore.saveSettings(
      {
        provider: "custom",
        endpoint: `http://localhost:${provider.server.identity.primaryPort}/v1`,
        model: "quiz-test",
      },
      ""
    );
    await withChatWindow(async (win, chat) => {
      await BrowserTestUtils.loadURIString({
        browser: win.gBrowser.selectedBrowser,
        uriString: RESTRICTED_URL,
      });
      await chat.open();
      chat.clear();
      await chat.autofill();
      const status = chat.element("status");
      is(
        status.getAttribute("data-l10n-id"),
        "native-chat-autofill-none",
        "Pages without quiz questions are reported"
      );
      ok(status.hasAttribute("data-error"), "The status is an error");
      is(provider.received.length, 0, "Nothing is sent to the provider");
      is(chat.messages.length, 0, "Nothing is added to the conversation");
      ok(!chat.element("autofill").disabled, "Autofill can be used again");

      await BrowserTestUtils.loadURIString({
        browser: win.gBrowser.selectedBrowser,
        uriString: "about:robots",
      });
      await chat.autofill();
      is(
        status.getAttribute("data-l10n-id"),
        "native-chat-autofill-none",
        "Privileged pages have no questions"
      );
    });
  } finally {
    await new Promise(resolve => provider.server.stop(resolve));
  }
});

function startOpenCode({ inputs = ["text"], failure = null } = {}) {
  const server = new HttpServer();
  const openCode = { server, sessions: [], prompts: [], deleted: [] };
  const reply = (response, status, body) => {
    response.setStatusLine("1.1", status, status === 200 ? "OK" : "Done");
    if (body) {
      response.setHeader("Content-Type", "application/json");
      response.write(JSON.stringify(body));
    }
  };
  const readBody = request =>
    JSON.parse(
      NetUtil.readInputStreamToString(
        request.bodyInputStream,
        request.bodyInputStream.available(),
        { charset: "UTF-8" }
      ) || "{}"
    );
  server.registerPathHandler("/api/info", (request, response) =>
    reply(response, 200, { version: "2.1.4" })
  );
  server.registerPathHandler("/api/model", (request, response) =>
    reply(response, 200, {
      data: [
        {
          providerID: "opencode",
          id: "quiz-model",
          capabilities: { input: inputs },
        },
      ],
    })
  );
  server.registerPathHandler("/api/session", (request, response) => {
    const id = `ses_${openCode.sessions.length + 1}`;
    openCode.sessions.push({ id, ...readBody(request) });
    reply(response, 200, { data: { id } });
  });
  server.registerPrefixHandler(
    "/api/experimental/session/",
    (request, response) => reply(response, 204)
  );
  server.registerPrefixHandler("/api/session/", (request, response) => {
    const [, id, action] = request.path.match(
      /^\/api\/session\/([^/]+)\/?(.*)$/
    );
    if (request.method === "DELETE") {
      openCode.deleted.push(id);
      reply(response, 204);
    } else if (action === "model") {
      reply(response, 204);
    } else if (action === "prompt") {
      openCode.prompts.push({ id, ...readBody(request) });
      reply(response, 200, { data: { id: "msg_1" } });
    } else if (action === "message") {
      const { text } = openCode.prompts.find(prompt => prompt.id === id);
      const number = text.match(/^Question (\d+)/m)[1];
      reply(response, 200, {
        data: failure
          ? [{ type: "idle", outcome: "failed", error: failure }]
          : [
              { type: "idle", outcome: "succeeded" },
              {
                type: "assistant",
                content: [{ type: "text", text: REPLIES[number].at(-1) }],
              },
            ],
      });
    } else {
      reply(response, 404, { message: "Not found" });
    }
  });
  server.start(-1);
  return openCode;
}

add_task(async function test_autofill_with_opencode_v2() {
  for (const failure of [
    null,
    { status: 429, message: "Free usage limit reached." },
  ]) {
    const openCode = startOpenCode({ failure });
    try {
      await NativeChatStore.saveSettings(
        {
          provider: "opencode-v2",
          endpoint: `http://localhost:${openCode.server.identity.primaryPort}`,
          model: "opencode/quiz-model",
        },
        ""
      );
      await withChatWindow(async (win, chat) => {
        const browser = win.gBrowser.selectedBrowser;
        await BrowserTestUtils.loadURIString({ browser, uriString: QUIZ_URL });
        await SpecialPowers.spawn(browser, [], () =>
          Promise.all([...content.document.images].map(image => image.decode()))
        );
        await chat.open();
        chat.clear();
        await chat.autofill();
        const status = chat.element("status");
        if (failure) {
          is(
            status.getAttribute("data-l10n-id"),
            "native-chat-provider-error",
            "The provider's error is shown"
          );
          ok(
            JSON.parse(status.getAttribute("data-l10n-args")).message.includes(
              "Free usage limit reached."
            ),
            "The error names the reason"
          );
          Assert.lessOrEqual(
            openCode.prompts.length,
            3,
            "No more questions are sent once the provider refuses"
          );
          return;
        }
        is(
          status.getAttribute("data-l10n-id"),
          "native-chat-autofill-done",
          "Every question is answered through OpenCode v2"
        );
        is(openCode.sessions.length, 14, "Each question has its own session");
        for (const session of openCode.sessions) {
          is(session.title, "Native Chat Quiz", "Quiz sessions are named");
          Assert.deepEqual(
            session.permissions,
            [{ action: "*", resource: "*", effect: "deny" }],
            "Quiz sessions cannot use tools"
          );
        }
        await TestUtils.waitForCondition(
          () => openCode.deleted.length === openCode.sessions.length,
          "Every quiz session is deleted"
        );
        ok(
          openCode.prompts.every(prompt => !prompt.files),
          "No pictures are sent to a model that only reads text"
        );
        const marker = openCode.prompts.find(prompt =>
          prompt.text.includes("Question 13 (")
        );
        ok(
          marker.text.includes("cannot be sent to you"),
          "The model is told that the picture is missing"
        );
        ok(
          marker.text.startsWith("You fill in online quiz questions"),
          "The autofill instructions come first"
        );
        await SpecialPowers.spawn(browser, [], () => {
          const doc = content.document;
          is(doc.querySelector('[name="q1:4_answer"]').value, "Au");
          is(doc.querySelector('[name="q1:7_sub0"]').value, "2");
          is(doc.querySelector('[name="q1:12_p1"]').value, "1");
        });
      });
    } finally {
      await new Promise(resolve => openCode.server.stop(resolve));
    }
  }
});
