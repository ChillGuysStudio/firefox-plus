/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  extractJSON,
  optionKey,
} from "moz-src:///browser/components/nativechat/NativeChatQuiz.sys.mjs";

export const SELECT_SYSTEM_PROMPT = `You answer the question visible in a screenshot of a web page, and a program then selects your answer on the page.

The answer controls on the page are outlined in the screenshot and labelled F1, F2 and so on. The message lists them with their kind and text.

Find the question that is most fully visible. If several are, take the topmost. Reply with only a JSON object like this:
{"answer": "short answer for the user", "select": ["F2"], "type": {"F5": "text to enter"}, "choose": {"F6": "b"}}

- answer: the answer to show the user, as short as possible: the correct option, value or text.
- select: the options, radio buttons or checkboxes to turn on. Give only those of the correct answer to this question; for a question with one answer, give one.
- type: the text to enter in text fields of the question.
- choose: for a dropdown, the letter of the correct option.

Leave out keys you do not need. Never pick controls that do not belong to the question, such as search boxes, navigation or settings. If there is no question, reply {"answer": "no question found"}. Think the question through, but reply with only the JSON object.`;

export const QUICK_ANSWER_SYSTEM_PROMPT = `You answer the question visible in a screenshot of a web page.

Find the question that is most fully visible. If several are, take the topmost. Reply with only the shortest possible answer: the correct option, value, or concise text, with no explanation. If there is no question, reply "no question found".`;

export const QUICK_ANSWER_PROMPT =
  "Answer the question visible in this screenshot.";

function quote(text) {
  return text ? `"${text}"` : "(no label)";
}

/**
 * Builds the message that lists the answer controls of a page.
 *
 * @param {object[]} choices The controls from NativeChatQuiz:Choices.
 * @returns {string}
 */
export function buildSelectPrompt(choices) {
  if (!choices.length) {
    return "The page has no answer controls that can be selected. Answer the question in the screenshot.";
  }
  const lines = choices.map(choice => {
    if (choice.kind === "toggle") {
      const kind = choice.multiple ? "checkbox" : "option";
      return `${choice.id}: ${kind} ${quote(choice.label)}${choice.checked ? " (currently on)" : ""}`;
    }
    if (choice.kind === "select") {
      const options = choice.options
        .map((option, index) => `${optionKey(index)}) ${option}`)
        .join(", ");
      return `${choice.id}: dropdown ${quote(choice.label)} with the options ${options}`;
    }
    return `${choice.id}: text field ${quote(choice.label)}`;
  });
  return `The answer controls on the page:\n${lines.join("\n")}`;
}

/**
 * Reads the model's reply to a screenshot question.
 *
 * @param {string} text The reply.
 * @param {object[]} choices The controls the model was given.
 * @returns {object} The answer for the user, and what to set on the page in
 *   the form NativeChatQuiz:Choose takes. A reply that is not JSON is
 *   returned as the answer, with nothing to set.
 */
export function parseSelectReply(text, choices) {
  const reply = extractJSON(text);
  const byId = new Map(choices.map(choice => [choice.id, choice]));
  const kind = (id, wanted) => byId.get(String(id).trim())?.kind === wanted;
  if (!reply) {
    return { answer: String(text).trim(), select: [], type: {}, choose: {} };
  }
  const select = [
    ...new Set(
      (Array.isArray(reply.select) ? reply.select : [])
        .map(id => String(id).trim())
        .filter(id => kind(id, "toggle"))
    ),
  ];
  const type = Object.fromEntries(
    Object.entries(reply.type ?? {}).filter(
      ([id, value]) =>
        kind(id, "text") && ["string", "number"].includes(typeof value)
    )
  );
  for (const id of Object.keys(type)) {
    type[id] = String(type[id]);
  }
  const choose = {};
  for (const [id, value] of Object.entries(reply.choose ?? {})) {
    if (!kind(id, "select")) {
      continue;
    }
    const options = byId.get(id).options;
    const letter = String(value).trim().toLowerCase().replace(/\)$/, "");
    let index = options.findIndex((_, i) => optionKey(i) === letter);
    if (index === -1) {
      index = options.findIndex(
        option => option.toLowerCase() === String(value).trim().toLowerCase()
      );
    }
    if (index !== -1) {
      choose[id] = index;
    }
  }
  const answer =
    typeof reply.answer === "string" || typeof reply.answer === "number"
      ? String(reply.answer).trim()
      : "";
  return { answer, select, type, choose };
}

/**
 * Describes what was set on the page, for the chat.
 *
 * @param {string[]} done The ids of the controls that were changed.
 * @param {object[]} choices
 * @param {object} parsed The result of parseSelectReply.
 * @returns {string[]}
 */
export function describeSelection(done, choices, parsed) {
  const byId = new Map(choices.map(choice => [choice.id, choice]));
  return done.map(id => {
    const choice = byId.get(id);
    if (id in parsed.type) {
      return `${choice.label || id}: ${parsed.type[id]}`;
    }
    if (id in parsed.choose) {
      return `${choice.label || id}: ${choice.options[parsed.choose[id]]}`;
    }
    return choice.label || id;
  });
}
