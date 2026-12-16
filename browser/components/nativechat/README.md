# Native floating chat

Firefox Plus includes a small, draggable chat button above the active web page.
The button and chat belong to the browser window. They stay available across
navigations, on internal pages, and in popup windows with the toolbars hidden.
Page scripts, styles, CSP, and extension permissions do not control the chat.
The chat also remains available in browser and DOM fullscreen.

Click the button or press **Alt+C** to open or close chat. **Ctrl+Alt+C**, or
**Command+Option+C** on macOS, is an alternative. **Alt+Shift+C** hides or restores
the whole interface. Either opening shortcut also restores a hidden button.
**Escape** closes chat while it has focus. Drag the button to move it anywhere
inside the page area. Its position persists and stays inside the window when
resized. Resize the chat using its bottom corner.

**Alt+Q** captures the visible page and answers the question in it. There is also
a camera button in the composer. The capture uses Firefox's renderer, works with
page scripts disabled, and excludes the chat and browser controls. Choose a
model that accepts images. The screenshot is sent only for that request. The
chat shows a small preview of it in the message; click the preview to enlarge
it. The preview is saved with the conversation, but the full screenshot is not.
A typed draft stays in the composer.

**Alt+Shift+Q**, or tapping/clicking anywhere on a page four times within 2
seconds (configurable in **Settings > Quick answer**), answers the visible
question without opening the chat. The answer is always added to the
conversation, so you can open the chat later to see it. This works on any
website. In **Settings > Quick answer**, you can independently configure:

- **Trigger on 4 taps/clicks within 2 s**: enables or disables the four-tap
  shortcut.
- **Auto-select answer on page**: outlines and labels visible controls (radio
  buttons, checkboxes, text fields, dropdowns, and custom ARIA controls) as F1,
  F2, and so on in the screenshot, then applies the model's answer without
  focusing anything (so no focus ring appears). Controls outside the viewport
  and in frames are not included, and only a single question is answered.
  - **On hover (0.5 s delay)**: applies each answer 0.5 seconds after hovering
    over it instead of immediately; once hovered, an answer still applies
    asynchronously even if the pointer leaves.
- **Show answer on screen**: displays the short answer in a draggable floating
  badge in the bottom-left corner (position persists across sessions, with
  configurable opacity and color). Clicking anywhere on the screen once hides
  it. Can be used alone (with auto-select off) or together with instant or
  on-hover auto-select.

**Alt+A**, or the checklist button in the composer, answers the Moodle quiz
questions on the page and fills in the answers. It supports multiple choice
(one or several answers), true/false, short answer, numerical, the three
calculated types, essay (plain text, TinyMCE or Atto), matching, random
short-answer matching, select missing words, embedded answers (Cloze), drag and
drop into text, drag and drop onto image, drag and drop markers, and ordering.
Each question is sent in its own request, up to three at a time. The model
replies with a JSON object that gives an answer for each field. A reply that
cannot be used is asked for again once. Questions that show a picture send a
capture of the question too. Drop zones and draggable items are labelled in the
capture, and marker questions get a pixel grid, so choose a model that accepts
images. Answers are entered the way a student would: by clicking and typing,
with Moodle's keyboard controls for drag and drop items, and by dragging
markers with the mouse. Moodle saves them when you change page or submit.
Finished and read-only questions are left unchanged. The chat lists what was
filled in; check the answers before you submit. With OpenCode, each question
uses a new session that is deleted afterwards. The session has every tool
denied, so text on a quiz page cannot make the agent run commands or edit
files. If the selected OpenCode v2 model does not accept images, questions are
sent without their picture and the model is told so. When the provider refuses
a request, for example because a usage limit was reached, the chat shows its
message and the remaining questions are not sent.

Lost the button? Press **Alt+Shift+R**, or open **Settings > Appearance > Reset
button position**. This restores it to the bottom-right corner, unhides it, and
resets button opacity to 60%. On macOS these shortcuts use the Option key.

**Settings > Appearance** has independent button and chat opacity sliders from
5% to 100%, plus a **Hide floating button (open with Alt+C)** checkbox to keep
the floating button hidden while still opening chat with **Alt+C**. Changes apply
immediately, persist without saving the provider form, and sync between open
browser windows. Defaults are 60% for the button and 95% for chat. The button
becomes fully visible on hover or keyboard focus.

Open **Settings**, choose a provider, and enter the API base URL, model ID, and
API key. Supported APIs are OpenAI, Google AI Studio, Vertex AI Express Mode,
Anthropic, OpenRouter, Grok, custom OpenAI-compatible servers, OpenCode (v1), and
OpenCode v2. The model ID comes from your provider. For OpenCode and OpenCode v2,
the model ID is optional and defaults to the server's configured default model.
A local server or OpenCode may leave the key empty. Remote endpoints require HTTPS;
HTTP is supported for loopback servers (`http://127.0.0.1:4096` for v1, `http://127.0.0.1:49374` for v2).
For OpenCode v2, you can paste an `opencode pair` link directly into either the API base URL
or password field; the browser will automatically redeem the code and store the server URL and token.
Settings save automatically as you make changes.

Press **Enter** to send and **Shift+Enter** for a new line. **Stop** cancels the
current request. **Alt+R**, **New** or `/reset` clears the conversation, removes
its attached files, resets provider session state, and cancels any pending reply.
Responses render as selectable plain text, including code and math notation. The
clipboard disguise is outside this port.

Attach files with the paperclip button, by dropping them on the chat, or by
pasting them into the message box. Any file up to 20 MB is accepted, and a
message can be just files. Files stay in the conversation until you reset it:
they are sent again with every later message, so the model can keep referring to
them. Text files, source code and data such as CSV or JSON are sent as text, and
so is the text of Word, Excel, PowerPoint and OpenDocument files. Images and PDFs
are sent as files to models that read them: images to every provider, PDFs to
OpenAI, Google, Anthropic, OpenRouter and OpenCode, and audio and video to
Google. OpenCode v2 reports which of these its selected model reads. For any
other file, the model is told the name and type of the file and that it cannot
read it. OpenCode keeps the files in its session, so they are sent only once;
when a new session starts, for example after a restart, the earlier messages
and their files are sent again. Large files make every request bigger, so reset
the chat when you no longer need them.

Messages go directly to the configured provider only when sent. The browser
includes a page screenshot only when you use the camera button or Alt+Q, and
quiz questions only when you use autofill. API keys are stored
in Firefox's encrypted password manager, scoped to each API base URL. Requests
omit cookies and referrers and reject redirects. Normal windows share the last
100 messages through `native-chat-history.json` in the Firefox profile, and
their attached files in the `native-chat-attachments` folder next to it. Messages
with files are kept longer than older messages without them. Private windows
start with an empty conversation and never save their messages, files or button
positions. Closing a private window discards its conversation. Provider settings
and saved credentials belong to the profile.

The UI uses a manual browser chrome popover, Firefox design tokens, and Fluent
strings. Browser-reserved XUL shortcuts work even when web content prevents
keyboard events. No content script, WebExtension, or website allowlist is used.
The browser must still be Firefox Plus; this does not change restrictions imposed
by a separate operating-system kiosk or a dedicated exam application.

Run the checks from the repository root after an artifact build:

```sh
./mach build
./mach xpcshell-test browser/components/nativechat/tests/unit
./mach mochitest --headless browser/components/nativechat/tests/browser
./mach lint -l eslint -l stylelint browser/components/nativechat browser/base/content/native-chat.css
```
