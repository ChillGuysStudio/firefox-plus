/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const QUIZ_ACTOR = "NativeChatQuiz";

export const AUTOFILL_SYSTEM_PROMPT = `You fill in online quiz questions for a program that enters the answers into the page. Each question has answer fields named F1, F2 and so on. In the question text, [F1] marks where field F1 is answered.

Work out the correct answer for every field, then reply with exactly one JSON object and no other text:
{"answers": {"F1": <value>, "F2": <value>}}

The value depends on the field type:
- choice: the letter of the single correct option, for example "c".
- choices: an array with the letter of every correct option, for example ["a", "d"].
- select: the letter of the correct option in that dropdown.
- text: a string with the exact answer to type. For a number, give only the number in the format the question asks for, without units unless the question asks for them.
- essay: a string with a complete written answer.
- drop: the letter of the item that belongs in that gap or zone.
- order: an array with the letter of every item, arranged in the correct order.
- points: an array of [x, y] positions in image pixels, one per marker, for example [[120, 45]]. Read the positions from the coordinate grid drawn on the image, and put each marker near the middle of its target area rather than on an edge.

Answer every field, using only the letters listed for it. Write text and essay answers in the language of the question. Think the question through before you reply, but put only the JSON object in the reply.`;

const TYPE_NAMES = {
  calculated: "calculated",
  calculatedmulti: "calculated multiple choice",
  calculatedsimple: "calculated",
  ddimageortext: "drag and drop onto image",
  ddmarker: "drag and drop markers",
  ddwtos: "drag and drop into text",
  essay: "essay",
  gapselect: "select missing words",
  match: "matching",
  multianswer: "embedded answers",
  multichoice: "multiple choice",
  numerical: "numerical",
  ordering: "ordering",
  randomsamatch: "matching",
  shortanswer: "short answer",
  truefalse: "true or false",
};

const MAX_ATTEMPTS = 2;
const MAX_SUMMARY_LENGTH = 280;
const MAX_CAPTURE_SCALE = 3;
const MAX_CAPTURE_SIZE = 2400;

/**
 * Returns the answer key for the option at a zero-based index: a to z, then
 * aa, ab and so on.
 *
 * @param {number} index
 * @returns {string}
 */
export function optionKey(index) {
  let key = "";
  let rest = index;
  do {
    key = String.fromCharCode(97 + (rest % 26)) + key;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return key;
}

function quote(text) {
  return JSON.stringify(text);
}

function listOptions(options) {
  return options.map((text, index) => `  ${optionKey(index)}. ${text}`);
}

function describeField(field, question) {
  const label = field.label ? ` for ${quote(field.label)}` : "";
  switch (field.kind) {
    case "choice":
      return [
        `${field.id}: choice, pick one${label}`,
        ...listOptions(field.options),
      ];
    case "choices":
      return [
        `${field.id}: choices, pick every correct option${label}`,
        ...listOptions(field.options),
      ];
    case "select":
      return [`${field.id}: select${label}`, ...listOptions(field.options)];
    case "text":
      return [`${field.id}: text${field.numeric ? ", a number" : ""}${label}`];
    case "essay":
      return [`${field.id}: essay${label}`];
    case "drop": {
      const place = field.zone
        ? `, the zone labelled ${field.id} on the image`
        : "";
      const items = question.groups?.[field.group] ?? [];
      return [
        `${field.id}: drop${place}, one item from group ${field.group} (${items
          .map((item, index) => optionKey(index))
          .join(", ")})`,
      ];
    }
    case "order":
      return [
        `${field.id}: order, every item in the correct order`,
        ...listOptions(field.items),
      ];
    case "points": {
      let count = "as many markers as needed";
      if (field.max === 1) {
        count = "exactly 1 marker";
      } else if (field.max > 1) {
        count = `up to ${field.max} markers`;
      }
      return [
        `${field.id}: points, ${count} labelled ${quote(field.label)} on the image (${field.width} x ${field.height} pixels)`,
      ];
    }
  }
  return [];
}

/**
 * Builds the user message that describes one question and its fields.
 *
 * @param {object} question A question as returned by the quiz actor.
 * @param {object} [options]
 * @param {boolean} [options.picture] Whether a picture of the question is
 *   sent with the prompt.
 * @returns {string}
 */
export function buildQuizPrompt(question, { picture = !!question.image } = {}) {
  const type = TYPE_NAMES[question.qtype] ?? question.qtype;
  const lines = [
    `Question ${question.number}${type ? ` (${type})` : ""}`,
    "",
    question.text.trim(),
    "",
    "Fields:",
  ];
  for (const field of question.fields) {
    lines.push(...describeField(field, question));
  }
  const groups = Object.entries(question.groups ?? {});
  if (groups.length) {
    lines.push("", "Draggable items:");
    for (const [group, items] of groups) {
      lines.push(`  group ${group}:`);
      items.forEach((item, index) =>
        lines.push(`    ${optionKey(index)}. ${item.text}`)
      );
    }
  }
  if (question.image && !picture) {
    lines.push(
      "",
      "The question shows a picture that cannot be sent to you. Answer from the text as well as you can."
    );
  } else if (question.image) {
    const notes = [
      "The attached image shows the question as it appears on the page.",
    ];
    if (question.image.zones?.length) {
      notes.push(
        "Drop zones are labelled with their field names and draggable items with their letters."
      );
    }
    if (question.image.grid) {
      notes.push(
        "A coordinate grid in image pixels is drawn over the picture, with the origin at its top-left corner."
      );
    }
    lines.push("", notes.join(" "));
  }
  return lines.join("\n");
}

/**
 * Finds the JSON object in a model reply, which may be wrapped in code fences
 * or surrounded by other text.
 *
 * @param {string} text
 * @returns {object|null}
 */
export function extractJSON(text) {
  const source = String(text ?? "").replace(/```(?:json)?/gi, "");
  const starts = [];
  for (let i = source.indexOf("{"); i >= 0 && starts.length < 20; ) {
    starts.push(i);
    i = source.indexOf("{", i + 1);
  }
  const ends = [];
  for (let i = source.lastIndexOf("}"); i >= 0 && ends.length < 20; ) {
    ends.push(i);
    i = i ? source.lastIndexOf("}", i - 1) : -1;
  }
  for (const start of starts) {
    for (const end of ends) {
      if (end <= start) {
        break;
      }
      const candidate = source.slice(start, end + 1);
      for (const attempt of [
        candidate,
        candidate.replace(/,\s*([}\]])/g, "$1"),
      ]) {
        try {
          const value = JSON.parse(attempt);
          if (value && typeof value === "object" && !Array.isArray(value)) {
            return value;
          }
        } catch {}
      }
    }
  }
  return null;
}

function normalizeText(value) {
  return String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findOption(value, options) {
  if (Array.isArray(value) && value.length === 1) {
    value = value[0];
  }
  if (typeof value === "string") {
    const key = value.trim().replace(/[.)]$/, "").toLowerCase();
    const byKey = options.findIndex(
      (option, index) => optionKey(index) === key
    );
    if (byKey >= 0) {
      return byKey;
    }
  }
  if (typeof value === "string" || typeof value === "number") {
    const text = normalizeText(value);
    const byText = options.findIndex(option => normalizeText(option) === text);
    if (byText >= 0) {
      return byText;
    }
    const number = Number(value);
    if (Number.isInteger(number) && number >= 1 && number <= options.length) {
      return number - 1;
    }
  }
  return -1;
}

function toList(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string" && value.includes(",")) {
    return value.split(",");
  }
  return value === undefined || value === null ? [] : [value];
}

function toPoint(value) {
  if (Array.isArray(value) && value.length === 2) {
    return value.map(Number);
  }
  if (value && typeof value === "object") {
    return [Number(value.x), Number(value.y)];
  }
  if (typeof value === "string") {
    const match = value.match(/(-?\d+(?:\.\d+)?)\D+(-?\d+(?:\.\d+)?)/);
    return match ? [Number(match[1]), Number(match[2])] : null;
  }
  return null;
}

function normalizeAnswer(field, value, question) {
  if (value === undefined || value === null) {
    return { error: "missing" };
  }
  switch (field.kind) {
    case "choice":
    case "select": {
      const index = findOption(value, field.options);
      return index >= 0
        ? { value: index }
        : { error: `${quote(String(value))} is not one of its letters` };
    }
    case "choices": {
      const indexes = toList(value).map(item =>
        findOption(item, field.options)
      );
      if (!indexes.length || indexes.includes(-1)) {
        return { error: "use an array of its option letters" };
      }
      return { value: [...new Set(indexes)].sort((a, b) => a - b) };
    }
    case "text":
    case "essay": {
      if (typeof value !== "string" && typeof value !== "number") {
        return { error: "use a string" };
      }
      const text = String(value).trim();
      return text ? { value: text } : { error: "the answer is empty" };
    }
    case "drop": {
      const items = question.groups?.[field.group] ?? [];
      const index = findOption(
        value,
        items.map(item => item.text)
      );
      return index >= 0
        ? { value: items[index].choice }
        : {
            error: `${quote(String(value))} is not an item of group ${field.group}`,
          };
    }
    case "order": {
      const indexes = toList(value).map(item => findOption(item, field.items));
      const unique = new Set(indexes);
      if (
        indexes.length !== field.items.length ||
        unique.size !== field.items.length ||
        unique.has(-1)
      ) {
        return { error: "list every item letter exactly once" };
      }
      return { value: indexes };
    }
    case "points": {
      let list = Array.isArray(value) ? value : [value];
      if (list.length === 2 && list.every(item => typeof item === "number")) {
        list = [list];
      }
      const points = list.map(toPoint);
      if (
        !points.length ||
        points.some(point => !point || !point.every(Number.isFinite))
      ) {
        return { error: "use an array of [x, y] pairs" };
      }
      const clamped = points.map(([x, y]) => [
        Math.round(Math.min(field.width, Math.max(0, x))),
        Math.round(Math.min(field.height, Math.max(0, y))),
      ]);
      return { value: field.max > 0 ? clamped.slice(0, field.max) : clamped };
    }
  }
  return { error: "unsupported field" };
}

/**
 * Reads a model reply for one question.
 *
 * @param {string} text The model reply.
 * @param {object} question The question it answers.
 * @returns {{answers: object, errors: string[]}} Answers ready for the quiz
 *   actor, keyed by field name, and a description of each field that could
 *   not be used.
 */
export function parseQuizReply(text, question) {
  const data = extractJSON(text);
  if (!data) {
    return { answers: {}, errors: ["the reply has no JSON object"] };
  }
  let source = data.answers;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    source = data;
  }
  const lookup = new Map(
    Object.entries(source).map(([name, value]) => [
      name.trim().toUpperCase(),
      value,
    ])
  );
  const answers = {};
  const errors = [];
  for (const field of question.fields) {
    const result = normalizeAnswer(field, lookup.get(field.id), question);
    if ("value" in result) {
      answers[field.id] = result.value;
    } else {
      errors.push(`${field.id}: ${result.error}`);
    }
  }
  return { answers, errors };
}

function shorten(text) {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_SUMMARY_LENGTH
    ? `${single.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
    : single;
}

/**
 * Describes the answer given to each field in readable form.
 *
 * @param {object} question
 * @param {object} answers Answers as returned by parseQuizReply.
 * @returns {Array<{id: string, text: string}>}
 */
export function describeAnswers(question, answers) {
  const described = [];
  for (const field of question.fields) {
    const value = answers[field.id];
    if (value === undefined) {
      continue;
    }
    let text;
    switch (field.kind) {
      case "choice":
      case "select":
        text = field.options[value];
        break;
      case "choices":
        text = value.map(index => field.options[index]).join(", ");
        break;
      case "text":
      case "essay":
        text = shorten(value);
        break;
      case "drop":
        text =
          question.groups?.[field.group]?.find(item => item.choice === value)
            ?.text ?? String(value);
        break;
      case "order":
        text = value.map(index => field.items[index]).join(" → ");
        break;
      case "points":
        text = `${field.label} ${value.map(([x, y]) => `(${x}, ${y})`).join(", ")}`;
        break;
    }
    if (field.label && !["points"].includes(field.kind)) {
      text = `${field.label} → ${text}`;
    }
    described.push({ id: field.id, text });
  }
  return described;
}

/**
 * Asks every frame of a browser for the quiz questions it contains.
 *
 * @param {MozBrowser} browser
 * @returns {Promise<Array<{windowGlobal: WindowGlobalParent, question: object}>>}
 */
export async function collectQuestions(browser) {
  const contexts =
    browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [];
  const found = await Promise.all(
    contexts.map(async context => {
      const windowGlobal = context.currentWindowGlobal;
      if (!windowGlobal) {
        return [];
      }
      try {
        const questions = await windowGlobal
          .getActor(QUIZ_ACTOR)
          .sendQuery("NativeChatQuiz:Collect");
        return (questions ?? []).map(question => ({ windowGlobal, question }));
      } catch {
        return [];
      }
    })
  );
  return found.flat();
}

function niceStep(span) {
  const target = span / 10;
  return (
    [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find(
      step => step >= target
    ) ?? 1000
  );
}

function drawBadge(context, text, x, y, scale, colors, onCorner = false) {
  context.font = `bold ${Math.round(12 * scale)}px sans-serif`;
  const padding = 3 * scale;
  const width = context.measureText(text).width + padding * 2;
  const height = 16 * scale;
  if (onCorner) {
    x -= width / 2;
    y -= height / 2;
  }
  context.fillStyle = colors.background;
  context.fillRect(x, y, width, height);
  context.strokeStyle = colors.border;
  context.lineWidth = Math.max(1, scale);
  context.strokeRect(x, y, width, height);
  context.fillStyle = colors.text;
  context.textBaseline = "middle";
  context.fillText(text, x + padding, y + height / 2);
}

/**
 * Draws a grid in natural image pixels over a picture: a labelled line every
 * step and a fainter one halfway between.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {object} grid Where the picture is, in CSS pixels, and its natural size.
 * @param {number} scale Canvas pixels per CSS pixel.
 */
function drawGrid(context, grid, scale) {
  const step = niceStep(Math.max(grid.naturalWidth, grid.naturalHeight));
  const left = grid.x * scale;
  const top = grid.y * scale;
  const right = (grid.x + grid.width) * scale;
  const bottom = (grid.y + grid.height) * scale;
  const labelHeight = 12 * scale;
  context.save();
  context.font = `bold ${Math.round(10 * scale)}px sans-serif`;
  context.textBaseline = "top";
  const label = (text, x, y) => {
    const width = context.measureText(text).width + 4 * scale;
    x = x + width > right ? x - width - 2 * scale : x;
    y = y + labelHeight > bottom ? y - labelHeight - 2 * scale : y;
    context.fillStyle = "rgba(255, 255, 255, 0.9)";
    context.fillRect(x, y, width, labelHeight);
    context.fillStyle = "#a0006a";
    context.fillText(text, x + 2 * scale, y + scale);
  };
  for (const vertical of [true, false]) {
    const size = vertical ? grid.naturalWidth : grid.naturalHeight;
    const ratio = vertical
      ? grid.width / grid.naturalWidth
      : grid.height / grid.naturalHeight;
    for (let value = 0; value <= size; value += step / 2) {
      const major = value % step === 0;
      const position = ((vertical ? grid.x : grid.y) + value * ratio) * scale;
      context.strokeStyle = major
        ? "rgba(255, 0, 170, 0.75)"
        : "rgba(255, 0, 170, 0.35)";
      context.lineWidth = Math.max(1, major ? scale : scale / 2);
      context.beginPath();
      if (vertical) {
        context.moveTo(position, top);
        context.lineTo(position, bottom);
      } else {
        context.moveTo(left, position);
        context.lineTo(right, position);
      }
      context.stroke();
      if (major && vertical) {
        label(String(value), position + scale, top + scale);
      } else if (major && value) {
        label(String(value), left + scale, position + scale);
      }
    }
  }
  context.restore();
}

/**
 * Renders the part of the page that shows a question, labelled so the model
 * can refer to its drop zones, items and coordinates.
 *
 * @param {WindowGlobalParent} windowGlobal
 * @param {object} image The image description of a question.
 * @param {Window} window A browser window, used to draw the labels.
 * @returns {Promise<{base64: string, mimeType: string}>}
 */
export async function captureQuestionImage(windowGlobal, image, window) {
  const { rect } = image;
  if (!(rect?.width > 0 && rect.height > 0)) {
    throw new Error("The question has no area to capture");
  }
  const scale = Math.max(
    0.1,
    Math.min(
      Number(image.scale) || 1,
      MAX_CAPTURE_SCALE,
      MAX_CAPTURE_SIZE / Math.max(rect.width, rect.height)
    )
  );
  const snapshot = await windowGlobal.drawSnapshot(
    new window.DOMRect(rect.x, rect.y, rect.width, rect.height),
    scale,
    "white"
  );
  try {
    const canvas = window.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = snapshot.width;
    canvas.height = snapshot.height;
    const context = canvas.getContext("2d");
    context.drawImage(snapshot, 0, 0);
    const ratio = snapshot.width / rect.width;
    if (image.grid) {
      drawGrid(context, image.grid, ratio);
    }
    for (const zone of image.zones ?? []) {
      context.strokeStyle = "#d70022";
      context.lineWidth = Math.max(1, ratio);
      context.strokeRect(
        zone.x * ratio,
        zone.y * ratio,
        zone.width * ratio,
        zone.height * ratio
      );
      drawBadge(context, zone.label, zone.x * ratio, zone.y * ratio, ratio, {
        background: "#ffe900",
        border: "#d70022",
        text: "#000",
      });
    }
    for (const item of image.items ?? []) {
      drawBadge(
        context,
        item.label,
        item.x * ratio,
        item.y * ratio,
        ratio,
        { background: "#0060df", border: "#002275", text: "#fff" },
        true
      );
    }
    return {
      base64: canvas.toDataURL("image/png").split(",")[1],
      mimeType: "image/png",
    };
  } finally {
    snapshot.close();
  }
}

/**
 * Answers one question with the model and fills the answer into the page.
 *
 * @param {object} entry An entry returned by collectQuestions.
 * @param {object} options
 * @param {Function} options.request Sends one request to the provider, given
 *   the user message, the optional image and the signal.
 * @param {Window} options.window A browser window, used to draw images.
 * @param {AbortSignal} options.signal
 * @param {boolean} [options.images] Whether the model accepts images.
 * @returns {Promise<object>} The question, the answers given, the fields that
 *   could not be answered or filled, and the error that stopped it, if any.
 */
export async function solveQuestion(
  entry,
  { request, window, signal, images = true }
) {
  const { windowGlobal, question } = entry;
  let image = null;
  if (question.image && images) {
    try {
      image = await captureQuestionImage(windowGlobal, question.image, window);
    } catch {
      image = null;
    }
  }
  const prompt = buildQuizPrompt(question, { picture: !!image });
  let parsed = { answers: {}, errors: [] };
  let note = "";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const reply = await request(
      note ? `${prompt}\n\n${note}` : prompt,
      image,
      signal
    );
    parsed = parseQuizReply(reply, question);
    if (!parsed.errors.length) {
      break;
    }
    note = `Your previous reply could not be used (${parsed.errors.join(
      "; "
    )}). Reply again with only the complete JSON object.`;
  }
  if (signal?.aborted) {
    throw signal.reason ?? new Error("aborted");
  }
  let results = {};
  if (Object.keys(parsed.answers).length) {
    const applied = await windowGlobal
      .getActor(QUIZ_ACTOR)
      .sendQuery("NativeChatQuiz:Apply", {
        key: question.key,
        answers: parsed.answers,
      });
    results = applied?.results ?? {};
  }
  const unfilled = question.fields
    .map(field => field.id)
    .filter(id => !(id in parsed.answers) || results[id] !== true);
  return { question, answers: parsed.answers, unfilled };
}
