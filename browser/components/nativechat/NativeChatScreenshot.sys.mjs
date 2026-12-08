/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const CHAT_SYSTEM_PROMPT =
  "You are a helpful AI assistant. Respond using Markdown formatting where appropriate: use **bold**, *italic*, `inline code`, ```code blocks```, bullet lists, numbered lists, and headers. For short factual answers (a letter, number, or single word) just reply directly without extra markup.";

export const SCREENSHOT_PROMPT = `You are a precise quiz-answering assistant. Your only job is to find and answer the question visible in this screenshot.

RULES - follow them exactly, no exceptions:
1. Do NOT describe, summarize, or comment on the screenshot.
2. Scan the screenshot for questions (quiz, test, exercise, form field, etc.). If multiple questions are visible, focus ONLY on the single question that is most fully visible (least cut off). If multiple questions are equally fully visible, choose the one that appears highest (topmost) in the screenshot.
3. If NO question is found -> respond with exactly: no question found
4. If a SINGLE-CHOICE question is found:
   - If options are labeled with letters (A, B, C, D, etc.) -> respond with ONLY the letter (e.g. "B"). No explanation.
   - If options are labeled with numbers (1, 2, 3, etc.) -> respond with ONLY the number (e.g. "3"). No explanation.
   - If options have no label (plain list) -> respond with ONLY the position number top-to-bottom (e.g. "2" for the second option). No explanation.
5. If a MULTIPLE-CHOICE question is found (multiple correct answers):
   - If options are labeled with letters -> respond with ONLY the correct letters, one per line (e.g. "A\\nC"). No explanation.
   - If options are labeled with numbers -> respond with ONLY the correct numbers, one per line (e.g. "1\\n4"). No explanation.
   - If options have no label -> respond with ONLY the correct position numbers, one per line. No explanation.
6. If any OTHER type of question is found (fill-in, short answer, calculation, etc.) -> respond with the shortest correct answer only. No explanation, no full sentences unless the answer itself is a sentence.

Begin.`;

const PREVIEW_WIDTH = 480;
const LABEL_COLORS = { background: "#ffe900", border: "#d70022", text: "#000" };

/**
 * Draws a small label, such as a field id, on a picture.
 *
 * @param {CanvasRenderingContext2D} context
 * @param {string} text
 * @param {number} x
 * @param {number} y
 * @param {number} scale Canvas pixels per CSS pixel.
 * @param {object} colors The background, border and text colors.
 * @param {boolean} [onCorner] Whether to center the label on (x, y).
 */
export function drawBadge(
  context,
  text,
  x,
  y,
  scale,
  colors,
  onCorner = false
) {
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

function createCanvas(window, width, height) {
  const canvas = window.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Captures the visible page.
 *
 * @param {Element} browser
 * @param {Window} window The browser window, used to draw.
 * @param {object} [options]
 * @param {object} [options.labels] Controls to label in the picture sent to
 *   the model: their ids and rectangles, and the viewport width, in CSS pixels.
 * @returns {Promise<object>} The picture for the model as base64 PNG, and a
 *   small JPEG preview without labels as a data URL.
 */
export async function capturePage(browser, window, { labels = null } = {}) {
  const width = browser.clientWidth;
  const height = browser.clientHeight;
  if (!width || !height || !browser.browsingContext?.currentWindowGlobal) {
    throw new Error("native-chat-screenshot-error");
  }
  const scale = Math.min(
    window.devicePixelRatio,
    2048 / Math.max(width, height)
  );
  const snapshot = await browser.drawSnapshot(
    0,
    0,
    width,
    height,
    scale,
    "white",
    true
  );
  if (!snapshot?.width || !snapshot?.height) {
    throw new Error("native-chat-screenshot-error");
  }
  try {
    const canvas = createCanvas(window, snapshot.width, snapshot.height);
    const context = canvas.getContext("2d");
    context.drawImage(snapshot, 0, 0);
    const shrink = Math.min(1, PREVIEW_WIDTH / snapshot.width);
    const small = createCanvas(
      window,
      Math.max(1, Math.round(snapshot.width * shrink)),
      Math.max(1, Math.round(snapshot.height * shrink))
    );
    small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
    const preview = small.toDataURL("image/jpeg", 0.8);
    if (labels?.choices.length && labels.width > 0) {
      const ratio = snapshot.width / labels.width;
      for (const { id, rect } of labels.choices) {
        context.strokeStyle = LABEL_COLORS.border;
        context.lineWidth = Math.max(1, ratio);
        context.strokeRect(
          rect.x * ratio,
          rect.y * ratio,
          rect.width * ratio,
          rect.height * ratio
        );
        drawBadge(
          context,
          id,
          rect.x * ratio,
          rect.y * ratio,
          ratio,
          LABEL_COLORS,
          true
        );
      }
    }
    return {
      base64: canvas.toDataURL("image/png").split(",")[1],
      mimeType: "image/png",
      preview,
    };
  } finally {
    snapshot.close();
  }
}
