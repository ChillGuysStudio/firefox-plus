/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

do_get_profile();
const { importAttachment, MAX_ATTACHMENT_TEXT } = ChromeUtils.importESModule(
  "moz-src:///browser/components/nativechat/NativeChatAttachments.sys.mjs"
);
const { NativeChatStore, MAX_MESSAGES, trimMessages } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs"
  );
const { buildRequest, requestReply, resetOpenCodeSessions, PROVIDERS } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/nativechat/NativeChatProvider.sys.mjs"
  );
const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { NetUtil } = ChromeUtils.importESModule(
  "resource://gre/modules/NetUtil.sys.mjs"
);
const { FileUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/FileUtils.sys.mjs"
);
const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
const PDF = new TextEncoder().encode("%PDF-1.7\n%test\n");

async function zip(entries) {
  const path = PathUtils.join(PathUtils.tempDir, "native-chat-test.zip");
  const writer = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
  writer.open(new FileUtils.File(path), 0x02 | 0x08 | 0x20);
  for (const [name, text] of Object.entries(entries)) {
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
      Ci.nsIStringInputStream
    );
    stream.setUTF8Data(text);
    writer.addEntryStream(
      name,
      Date.now() * 1000,
      Ci.nsIZipWriter.COMPRESSION_DEFAULT,
      stream,
      false
    );
  }
  writer.close();
  const bytes = await IOUtils.read(path);
  await IOUtils.remove(path);
  return bytes;
}

function body(request) {
  return JSON.parse(
    NetUtil.readInputStreamToString(
      request.bodyInputStream,
      request.bodyInputStream.available(),
      { charset: "UTF-8" }
    )
  );
}

function json(response, data) {
  response.setStatusLine("1.1", 200, "OK");
  response.setHeader("Content-Type", "application/json");
  response.write(JSON.stringify(data));
}

add_task(async function test_import_any_file() {
  const image = await importAttachment({
    name: "photo.bin",
    type: "",
    bytes: PNG,
  });
  Assert.equal(image.kind, "image", "Images are recognised by their bytes");
  Assert.equal(image.mimeType, "image/png");
  Assert.equal(image.size, PNG.byteLength);

  const pdf = await importAttachment({
    name: "lecture.pdf",
    type: "application/pdf",
    bytes: PDF,
  });
  Assert.equal(pdf.kind, "pdf");

  const code = await importAttachment({
    name: "main.rs",
    type: "",
    bytes: new TextEncoder().encode('fn main() { println!("é"); }'),
  });
  Assert.equal(code.kind, "text", "Source code is read as text");
  Assert.equal(code.text, 'fn main() { println!("é"); }');

  const latin = await importAttachment({
    name: "notes.txt",
    type: "text/plain",
    bytes: new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
  });
  Assert.equal(latin.text, "café", "Legacy encodings of text files are read");

  const long = await importAttachment({
    name: "big.log",
    type: "",
    bytes: new TextEncoder().encode("a".repeat(MAX_ATTACHMENT_TEXT + 10)),
  });
  Assert.ok(long.text.endsWith("[The rest of the file was cut off.]"));

  const audio = await importAttachment({
    name: "talk.mp3",
    type: "audio/mpeg",
    bytes: new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x00]),
  });
  Assert.equal(audio.kind, "audio");

  const archive = await importAttachment({
    name: "data.bin",
    type: "",
    bytes: new Uint8Array([0x00, 0x01, 0x02, 0xff]),
  });
  Assert.equal(archive.kind, "file", "Unknown files are still accepted");
  Assert.equal(archive.mimeType, "application/octet-stream");

  const docx = await importAttachment({
    name: "essay.docx",
    type: "",
    bytes: await zip({
      "[Content_Types].xml": "<Types/>",
      "word/document.xml":
        '<w:document><w:body><w:p><w:r><w:t>Title &amp; intro</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Second </w:t></w:r><w:r><w:tab/><w:t>line</w:t></w:r></w:p></w:body></w:document>',
    }),
  });
  Assert.equal(docx.kind, "text", "Word documents are read as text");
  Assert.equal(docx.text, "Title & intro\nSecond \tline");

  const xlsx = await importAttachment({
    name: "grades.xlsx",
    type: "",
    bytes: await zip({
      "xl/workbook.xml": "<workbook/>",
      "xl/sharedStrings.xml":
        "<sst><si><t>Name</t></si><si><t>Ana</t></si></sst>",
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Grade</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>9.5</v></c></row></sheetData></worksheet>',
    }),
  });
  Assert.equal(xlsx.text, "Sheet 1\nName\tGrade\nAna\t9.5");

  const pptx = await importAttachment({
    name: "slides.pptx",
    type: "",
    bytes: await zip({
      "ppt/presentation.xml": "<p:presentation/>",
      "ppt/slides/slide2.xml":
        "<p:sld><a:p><a:r><a:t>Two</a:t></a:r></a:p></p:sld>",
      "ppt/slides/slide10.xml":
        "<p:sld><a:p><a:r><a:t>Ten</a:t></a:r></a:p></p:sld>",
      "ppt/slides/slide1.xml":
        "<p:sld><a:p><a:r><a:t>One</a:t></a:r></a:p></p:sld>",
    }),
  });
  Assert.equal(pptx.text, "Slide 1\nOne\n\nSlide 2\nTwo\n\nSlide 3\nTen");

  const plainZip = await importAttachment({
    name: "code.zip",
    type: "application/zip",
    bytes: await zip({ "a.txt": "hello" }),
  });
  Assert.equal(plainZip.kind, "file", "Other zip files are kept as files");
});

add_task(async function test_saved_attachments() {
  Assert.deepEqual(await NativeChatStore.loadHistory(), []);
  const text = await NativeChatStore.saveAttachment({
    name: "notes.md",
    mimeType: "text/markdown",
    kind: "text",
    size: 5,
    text: "# Hi",
  });
  const image = await NativeChatStore.saveAttachment({
    name: "photo.png",
    mimeType: "image/png",
    kind: "image",
    size: PNG.byteLength,
    bytes: PNG,
  });
  Assert.ok(!("text" in text), "History keeps only the metadata");
  Assert.equal((await NativeChatStore.readAttachment(text)).text, "# Hi");
  Assert.deepEqual(
    Array.from((await NativeChatStore.readAttachment(image)).bytes),
    Array.from(PNG)
  );
  const dir = PathUtils.join(PathUtils.profileDir, "native-chat-attachments");
  NativeChatStore.saveHistory([
    { role: "user", content: "", attachments: [text, image] },
    { role: "assistant", content: "Got them" },
  ]);
  const history = await NativeChatStore.loadHistory();
  Assert.deepEqual(history[0].attachments, [text, image]);

  const filler = Array.from({ length: MAX_MESSAGES + 5 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user",
    content: String(index),
  }));
  const trimmed = trimMessages([history[0], ...filler]);
  Assert.equal(trimmed.length, MAX_MESSAGES);
  Assert.deepEqual(
    trimmed[0].attachments,
    [text, image],
    "Messages with files outlive older text messages"
  );

  NativeChatStore.saveHistory([
    { role: "user", content: "", attachments: [image] },
  ]);
  await TestUtils.waitForCondition(
    async () => !(await IOUtils.exists(PathUtils.join(dir, text.id))),
    "A file that leaves the history is deleted"
  );
  Assert.ok(await IOUtils.exists(PathUtils.join(dir, image.id)));

  NativeChatStore.saveHistory([]);
  await TestUtils.waitForCondition(
    async () => !(await IOUtils.exists(dir)),
    "Clearing the chat deletes every attached file"
  );
});

add_task(function test_attachments_in_requests() {
  const messages = [
    {
      role: "user",
      content: "Summarise these",
      attachments: [
        {
          name: "notes.txt",
          mimeType: "text/plain",
          kind: "text",
          text: "Exam is on Friday",
        },
        {
          name: "photo.png",
          mimeType: "image/png",
          kind: "image",
          base64: "aW1n",
        },
        {
          name: "lecture.pdf",
          mimeType: "application/pdf",
          kind: "pdf",
          base64: "cGRm",
        },
        {
          name: "talk.mp3",
          mimeType: "audio/mpeg",
          kind: "audio",
          base64: "bXAz",
        },
      ],
    },
    { role: "assistant", content: "Done" },
    { role: "user", content: "And again?" },
  ];
  const request = provider =>
    buildRequest(
      { provider, endpoint: PROVIDERS[provider], model: "m" },
      "key",
      messages
    ).body;

  const openai = request("openai").messages[1].content;
  Assert.equal(openai[0].type, "text");
  Assert.ok(openai[0].text.startsWith("Summarise these"));
  Assert.ok(
    openai[0].text.includes(
      '<file name="notes.txt">\nExam is on Friday\n</file>'
    ),
    "Text files are included in the message"
  );
  Assert.ok(
    openai[0].text.includes(
      '<file name="talk.mp3" type="audio/mpeg">The user attached this file, but it cannot be sent to this model.</file>'
    ),
    "The model is told about files it cannot read"
  );
  Assert.deepEqual(openai[1], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,aW1n" },
  });
  Assert.deepEqual(openai[2], {
    type: "file",
    file: {
      filename: "lecture.pdf",
      file_data: "data:application/pdf;base64,cGRm",
    },
  });
  Assert.equal(request("openai").messages[3].content, "And again?");

  const custom = request("custom").messages[1].content;
  Assert.equal(custom.length, 2, "Local servers get images but no PDFs");
  Assert.ok(custom[0].text.includes('<file name="lecture.pdf"'));

  const gemini = request("gemini").contents[0].parts;
  Assert.deepEqual(
    gemini.slice(1).map(part => part.inline_data.mime_type),
    ["image/png", "application/pdf", "audio/mpeg"],
    "Gemini reads audio too"
  );
  Assert.ok(!gemini[0].text.includes("talk.mp3"));

  const anthropic = request("anthropic").messages[0].content;
  Assert.deepEqual(
    anthropic.map(part => part.type),
    ["image", "document", "text"]
  );

  const restricted = buildRequest(
    { provider: "openai", endpoint: PROVIDERS.openai, model: "m" },
    "key",
    messages,
    null,
    null,
    []
  ).body.messages[1].content;
  Assert.equal(
    typeof restricted,
    "string",
    "A model that reads no files gets only text"
  );

  const opencode = request("opencode");
  Assert.deepEqual(opencode.parts, [{ type: "text", text: "And again?" }]);

  const first = [messages[0]];
  const v1 = buildRequest(
    { provider: "opencode", endpoint: PROVIDERS.opencode, model: "" },
    "",
    first
  ).body.parts;
  Assert.deepEqual(
    v1.map(part => part.filename ?? part.type),
    ["photo.png", "lecture.pdf", "text"]
  );
  const v2 = buildRequest(
    { provider: "opencode-v2", endpoint: PROVIDERS["opencode-v2"], model: "" },
    "",
    first
  ).body;
  Assert.deepEqual(v2.files, [
    { uri: "data:image/png;base64,aW1n", name: "photo.png" },
    { uri: "data:application/pdf;base64,cGRm", name: "lecture.pdf" },
  ]);
});

add_task(async function test_opencode_v2_new_session_keeps_files() {
  resetOpenCodeSessions();
  const server = new HttpServer();
  const prompts = [];
  let sessions = 0;
  server.registerPathHandler("/api/info", (request, response) =>
    json(response, { version: "2" })
  );
  server.registerPathHandler("/api/session", (request, response) =>
    json(response, { data: { id: `ses_${++sessions}` } })
  );
  server.registerPrefixHandler("/api/session/", (request, response) => {
    if (request.path.endsWith("/prompt")) {
      prompts.push({ path: request.path, ...body(request) });
      json(response, { data: {} });
    } else {
      json(response, {
        data: [
          { type: "idle", outcome: "succeeded" },
          { type: "assistant", content: [{ type: "text", text: "ok" }] },
        ],
      });
    }
  });
  server.registerPrefixHandler("/api/experimental/session/", (_, response) => {
    response.setStatusLine("1.1", 204, "No Content");
  });
  server.start(-1);
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
  const settings = {
    provider: "opencode-v2",
    endpoint: `http://localhost:${server.identity.primaryPort}`,
    model: "",
  };
  const withFile = {
    role: "user",
    content: "Read this",
    attachments: [
      {
        name: "lecture.pdf",
        mimeType: "application/pdf",
        kind: "pdf",
        base64: "cGRm",
      },
    ],
  };
  await requestReply(settings, "", [withFile], null);
  Assert.equal(prompts[0].files.length, 1);
  const conversation = [
    withFile,
    { role: "assistant", content: "Read it" },
    { role: "user", content: "Question two" },
  ];
  await requestReply(settings, "", conversation, null);
  Assert.equal(sessions, 1);
  Assert.ok(!prompts[1].files, "The session already has the file");
  Assert.ok(prompts[1].text.endsWith("Question two"));

  resetOpenCodeSessions();
  await requestReply(settings, "", conversation, null);
  Assert.equal(sessions, 2);
  Assert.equal(
    prompts[2].files.length,
    1,
    "A new session gets the files again"
  );
  Assert.ok(prompts[2].text.includes("User: Read this"));
  Assert.ok(prompts[2].text.includes("Assistant: Read it"));
  Assert.ok(prompts[2].text.endsWith("The new message:\n\nQuestion two"));
  resetOpenCodeSessions();
});
