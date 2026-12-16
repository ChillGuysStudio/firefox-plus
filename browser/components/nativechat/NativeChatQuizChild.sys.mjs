/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const SKIPPED_TAGS = new Set([
  "button",
  "input",
  "noscript",
  "option",
  "script",
  "select",
  "style",
  "template",
  "textarea",
]);
const SKIPPED_CLASSES = [
  "accesshide",
  "dd-original",
  "draghome",
  "im-controls",
  "questionflag",
  "sr-only",
  "validationerror",
  "visually-hidden",
];
const HIDDEN_SELECTOR = ".accesshide, .visually-hidden, .sr-only, .d-none";
const TEXT_INPUT_TYPES = new Set([
  "text",
  "number",
  "search",
  "email",
  "url",
  "tel",
]);
const NUMERIC_TYPES = new Set(["numerical", "calculated", "calculatedsimple"]);
const CHOICE_SELECTOR = [
  "input",
  "select",
  "textarea",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
].join(", ");
const MAX_CHOICES = 100;
const MAX_LABEL_LENGTH = 160;
const MAX_CAPTURE_SIZE = 2400;
const MIN_PICTURE_SIZE = 32;
const DOCUMENT_POSITION_FOLLOWING = 4;

const numericSuffix = (element, prefix) => {
  for (const name of element.classList) {
    const match = name.match(new RegExp(`^${prefix}(\\d+)$`));
    if (match) {
      return match[1];
    }
  }
  return null;
};

const optionKey = index => {
  let key = "";
  let rest = index;
  do {
    key = String.fromCharCode(97 + (rest % 26)) + key;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return key;
};

const parseCoords = value =>
  String(value || "")
    .split(";")
    .filter(Boolean)
    .map(pair => pair.split(",").map(Number));

/**
 * Reads one Moodle question: its answer fields, the question text with the
 * place of each field marked, and what to show the model as a picture.
 */
class QuestionReader {
  constructor(win, que, formulation, index) {
    this.win = win;
    this.doc = win.document;
    this.que = que;
    this.formulation = formulation;
    this.index = index;
    this.candidates = [];
    this.anchors = new Map();
    this.skipped = new Set();
    this.handledRoots = new Set();
    this.groups = {};
    this.needsPicture = false;
    this.zones = [];
    this.items = [];
    this.grid = null;
  }

  read() {
    this.readOrdering();
    this.readPlaces();
    this.readMarkers();
    this.readControls();
    if (!this.candidates.length) {
      return null;
    }
    this.candidates.sort((a, b) =>
      a.anchor.compareDocumentPosition(b.anchor) & DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1
    );
    const fields = this.candidates.map((candidate, index) => {
      const id = `F${index + 1}`;
      candidate.data = { id, kind: candidate.kind, ...candidate.props };
      if (candidate.token) {
        this.anchors.set(candidate.token, `[${id}]`);
      }
      return candidate;
    });
    this.labelPictureAreas(fields);
    const text = this.renderText();
    const qtype =
      [...this.que.classList].find(name => name !== "que") ?? "unknown";
    const number =
      this.que.querySelector(".info .qno")?.textContent.trim() ||
      String(this.index);
    const data = {
      key: this.que.id || `que-${this.index}`,
      number,
      qtype,
      text,
      fields: fields.map(field => field.data),
      groups: Object.fromEntries(
        Object.entries(this.groups).map(([group, items]) => [
          group,
          items.map(({ choice, text: itemText }) => ({
            choice,
            text: itemText,
          })),
        ])
      ),
      image: this.needsPicture ? this.describePicture(fields) : null,
    };
    return { data, fields, que: this.que };
  }

  add(kind, props, anchor, refs = {}, token = anchor) {
    this.candidates.push({ kind, props, anchor, token, ...refs });
  }

  isUsable(element) {
    return (
      !element.disabled &&
      !element.readOnly &&
      !element.closest(HIDDEN_SELECTOR) &&
      ![...this.handledRoots].some(root => root.contains(element)) &&
      element.checkVisibility()
    );
  }

  readOrdering() {
    for (const list of this.formulation.querySelectorAll("ul.sortablelist")) {
      const suffix = list.id.match(/(\d+)$/)?.[1];
      const input =
        (suffix &&
          this.formulation.querySelector(
            `input[type="hidden"][name$="_response_${suffix}"]`
          )) ||
        this.formulation.querySelector(
          'input[type="hidden"][name*="_response_"]'
        );
      const items = [...list.querySelectorAll(":scope > li.sortableitem")];
      if (!input || !items.length || list.closest(".notifyproblem")) {
        continue;
      }
      if (items.some(item => item.querySelector("img"))) {
        this.needsPicture = true;
      }
      this.handledRoots.add(list);
      this.add(
        "order",
        {
          items: items.map(item =>
            this.plainText(item.querySelector("[data-itemcontent]") ?? item)
          ),
        },
        list,
        { list, input, itemElements: items }
      );
    }
  }

  readPlaces() {
    const inputs = [...this.formulation.querySelectorAll("input.placeinput")];
    if (!inputs.length) {
      return;
    }
    const isImage = !!this.formulation.querySelector(".dropzone");
    for (const input of inputs) {
      const place = numericSuffix(input, "place");
      const group = numericSuffix(input, "group");
      const drop = this.formulation.querySelector(
        `.drop.place${place}, .dropzone.place${place}`
      );
      if (!place || !group || !drop) {
        continue;
      }
      if (!this.groups[group]) {
        this.readGroup(group);
      }
      const zone = drop.classList.contains("dropzone");
      this.add(
        "drop",
        { group, zone },
        drop,
        { input, drop, itemCount: this.groups[group].length },
        zone ? null : drop
      );
      this.skipped.add(drop);
    }
    for (const home of this.formulation.querySelectorAll(
      ".answercontainer, .draghomes"
    )) {
      this.skipped.add(home);
    }
    if (isImage) {
      const area = this.formulation.querySelector(".ddarea");
      if (area) {
        this.handledRoots.add(area);
        this.pictureArea = area;
      }
      this.needsPicture = true;
    }
  }

  readGroup(group) {
    const byChoice = new Map();
    for (const element of this.formulation.querySelectorAll(
      `.draghome.group${group}`
    )) {
      const choice = numericSuffix(element, "choice");
      if (!choice) {
        continue;
      }
      const existing = byChoice.get(choice);
      const isHome =
        !element.classList.contains("dragplaceholder") &&
        !element.classList.contains("placed");
      if (!existing || (isHome && !existing.isHome)) {
        byChoice.set(choice, { element, isHome });
      }
    }
    this.groups[group] = [...byChoice.entries()]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([choice, { element }]) => {
        const picture = element.querySelector("img");
        if (picture) {
          this.needsPicture = true;
        }
        let text = this.plainText(element);
        if (picture) {
          text = text
            ? `${text} (picture)`
            : `picture${picture.alt ? `: ${picture.alt}` : ""}`;
        }
        return { choice: Number(choice), text, element };
      });
  }

  readMarkers() {
    const inputs = [...this.formulation.querySelectorAll("input.choices")];
    const image = this.formulation.querySelector("img.dropbackground");
    if (!inputs.length || !image?.naturalWidth) {
      return;
    }
    const area = image.closest(".ddarea") ?? image.parentElement;
    for (const input of inputs) {
      const choice = numericSuffix(input, "choice");
      if (!choice) {
        continue;
      }
      const marker =
        this.formulation.querySelector(
          `.dd-original .marker.choice${choice} .markertext`
        ) ??
        this.formulation.querySelector(`.marker.choice${choice} .markertext`);
      this.add(
        "points",
        {
          label: marker ? this.plainText(marker) : `marker ${choice}`,
          max: Number(numericSuffix(input, "noofdrags") ?? 0),
          width: image.naturalWidth,
          height: image.naturalHeight,
        },
        input,
        { input, image, area, choice },
        null
      );
    }
    this.handledRoots.add(area);
    for (const form of this.formulation.querySelectorAll(".ddform")) {
      this.handledRoots.add(form);
    }
    this.pictureArea = area;
    this.markerImage = image;
    this.needsPicture = true;
  }

  readControls() {
    const radios = new Map();
    const checkboxes = new Map();
    for (const element of this.formulation.querySelectorAll(
      "input, select, textarea, [contenteditable]"
    )) {
      if (element.localName === "input") {
        const type = element.type;
        if (type === "radio") {
          if (element.value !== "-1" && this.isUsable(element)) {
            const list = radios.get(element.name) ?? [];
            list.push(element);
            radios.set(element.name, list);
          }
        } else if (type === "checkbox") {
          if (this.isUsable(element)) {
            const name = element.name.replace(/\d+$/, "");
            const list = checkboxes.get(name) ?? [];
            list.push(element);
            checkboxes.set(name, list);
          }
        } else if (TEXT_INPUT_TYPES.has(type) && this.isUsable(element)) {
          this.add(
            "text",
            {
              numeric:
                type === "number" ||
                NUMERIC_TYPES.has([...this.que.classList][1]),
              ...this.labelFor(element),
            },
            element,
            { input: element }
          );
        }
      } else if (element.localName === "select") {
        if (this.isUsable(element)) {
          this.readSelect(element);
        }
      } else if (element.localName === "textarea") {
        this.readTextarea(element);
      } else if (
        element.isContentEditable &&
        this.isUsable(element) &&
        !element.parentElement?.closest("[contenteditable]") &&
        this.doc.getElementById(element.id.replace(/editable$/, ""))
          ?.localName !== "textarea"
      ) {
        this.add("essay", {}, element, { editable: element });
        this.skipped.add(element);
      }
    }
    for (const inputs of radios.values()) {
      this.readChoices("choice", inputs);
    }
    for (const inputs of checkboxes.values()) {
      this.readChoices("choices", inputs);
    }
  }

  readSelect(select) {
    const options = [...select.options].filter(
      (option, index) =>
        option.value !== "" &&
        this.plainText(option) &&
        !(index === 0 && /^\s*(choose|select|--)/i.test(option.textContent))
    );
    if (!options.length) {
      return;
    }
    this.add(
      "select",
      {
        options: options.map(option => this.plainText(option)),
        ...this.labelFor(select),
      },
      select,
      { select, optionElements: options }
    );
  }

  readTextarea(textarea) {
    if (textarea.disabled || textarea.readOnly) {
      return;
    }
    if (this.isUsable(textarea)) {
      this.add("essay", {}, textarea, { textarea });
      return;
    }
    const frame = textarea.id
      ? this.doc.getElementById(`${textarea.id}_ifr`)
      : null;
    const editable = textarea.id
      ? this.doc.getElementById(`${textarea.id}editable`)
      : null;
    if (frame?.contentDocument?.body) {
      const container = frame.closest(".tox-tinymce") ?? frame;
      this.handledRoots.add(container);
      this.add("essay", {}, container, { textarea, frame });
    } else if (editable?.isContentEditable) {
      const container = editable.closest(".editor_atto") ?? editable;
      this.handledRoots.add(container);
      this.add("essay", {}, container, { textarea, editable });
    }
  }

  readChoices(kind, inputs) {
    const containers = inputs.map(input => this.optionContainer(input, inputs));
    this.add(
      kind,
      {
        options: inputs.map((input, index) =>
          this.optionText(input, containers[index])
        ),
      },
      containers[0],
      { inputs }
    );
    containers.slice(1).forEach(container => this.skipped.add(container));
  }

  optionContainer(input, group) {
    if (group.length === 1) {
      return input.labels?.[0]?.parentElement === input.parentElement
        ? input.parentElement
        : input;
    }
    let node = input;
    while (
      node.parentElement &&
      node.parentElement !== this.formulation &&
      !group.some(
        other => other !== input && node.parentElement.contains(other)
      )
    ) {
      node = node.parentElement;
    }
    return node;
  }

  optionText(input, container) {
    const labelId = input.getAttribute("aria-labelledby")?.split(/\s+/)[0];
    const label =
      (labelId && this.doc.getElementById(labelId)) || input.labels?.[0];
    return this.plainText(label ?? container) || input.value;
  }

  labelFor(element) {
    const row = element.closest("tr");
    if (row && this.formulation.contains(row)) {
      const cell = row.querySelector("td.text") ?? row.cells?.[0];
      if (cell && !cell.contains(element)) {
        const label = this.plainText(cell);
        if (label) {
          return { label };
        }
      }
    }
    return {};
  }

  labelPictureAreas(fields) {
    if (!this.pictureArea) {
      return;
    }
    const zones = fields.filter(
      field => field.data.kind === "drop" && field.data.zone
    );
    const markers = fields.filter(field => field.data.kind === "points");
    if (zones.length) {
      this.anchors.set(
        this.pictureArea,
        `[picture with the drop zones ${zones.map(field => field.data.id).join(", ")}]`
      );
    } else if (markers.length) {
      this.anchors.set(
        this.pictureArea,
        `[picture on which to place the markers ${markers
          .map(field => field.data.id)
          .join(", ")}]`
      );
    }
  }

  describePicture(fields) {
    const win = this.win;
    const bounds = this.formulation.getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      return null;
    }
    const relative = rect => ({
      x: rect.left - bounds.left,
      y: rect.top - bounds.top,
      width: rect.width,
      height: rect.height,
    });
    let scale = 1.5;
    const image = this.markerImage;
    const background =
      image ?? this.formulation.querySelector("img.dropbackground");
    if (background?.naturalWidth && background.clientWidth) {
      scale = Math.min(
        3,
        Math.max(1.5, background.naturalWidth / background.clientWidth)
      );
    }
    scale = Math.max(
      0.5,
      Math.min(scale, MAX_CAPTURE_SIZE / Math.max(bounds.width, bounds.height))
    );
    const zones = fields
      .filter(field => field.data.kind === "drop" && field.data.zone)
      .map(field => ({
        label: field.data.id,
        ...relative(field.drop.getBoundingClientRect()),
      }));
    const groupCount = Object.keys(this.groups).length;
    const items = [];
    for (const [group, list] of Object.entries(this.groups)) {
      list.forEach((item, index) => {
        const rect = item.element.getBoundingClientRect();
        if (rect.width && rect.height && item.element.checkVisibility()) {
          items.push({
            label:
              groupCount > 1 ? `${group}${optionKey(index)}` : optionKey(index),
            ...relative(rect),
          });
        }
      });
    }
    let grid = null;
    if (image?.naturalWidth) {
      const rect = image.getBoundingClientRect();
      grid = {
        x: rect.left + image.clientLeft - bounds.left,
        y: rect.top + image.clientTop - bounds.top,
        width: image.clientWidth,
        height: image.clientHeight,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
      };
    }
    return {
      rect: {
        x: bounds.left + win.scrollX,
        y: bounds.top + win.scrollY,
        width: bounds.width,
        height: bounds.height,
      },
      scale,
      zones,
      items,
      grid,
    };
  }

  isSkipped(element) {
    return (
      this.skipped.has(element) ||
      this.handledRoots.has(element) ||
      SKIPPED_TAGS.has(element.localName) ||
      SKIPPED_CLASSES.some(name => element.classList.contains(name))
    );
  }

  isPicture(element) {
    if (element.classList.contains("icon")) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width >= MIN_PICTURE_SIZE && rect.height >= MIN_PICTURE_SIZE;
  }

  walk(root, parts, { anchors = true, extraSkip = null } = {}) {
    for (const node of root.childNodes) {
      if (node.nodeType === node.TEXT_NODE) {
        parts.push(node.data.replace(/\s+/g, " "));
        continue;
      }
      if (node.nodeType !== node.ELEMENT_NODE) {
        continue;
      }
      if (anchors && this.anchors.has(node)) {
        parts.push(` ${this.anchors.get(node)} `);
        continue;
      }
      if (
        (anchors && this.isSkipped(node)) ||
        (!anchors &&
          SKIPPED_CLASSES.some(name => node.classList.contains(name))) ||
        (extraSkip && node.matches(extraSkip))
      ) {
        continue;
      }
      const tag = node.localName;
      if (tag === "br") {
        parts.push("\n");
        continue;
      }
      if (tag === "img") {
        if (this.isPicture(node)) {
          this.needsPicture = true;
          const alt = node.alt?.trim();
          parts.push(alt ? ` [picture: ${alt}] ` : " [picture] ");
        }
        continue;
      }
      if (tag === "mjx-container" || tag === "math") {
        this.needsPicture = true;
        const text = (
          node.querySelector("mjx-assistive-mml") ?? node
        ).textContent.trim();
        parts.push(` ${text} `);
        continue;
      }
      if (tag === "svg" || tag === "canvas" || tag === "video") {
        if (this.isPicture(node)) {
          this.needsPicture = true;
          parts.push(" [picture] ");
        }
        continue;
      }
      const display = this.win.getComputedStyle(node)?.display ?? "inline";
      if (display === "none") {
        continue;
      }
      const block =
        !display.startsWith("inline") &&
        display !== "contents" &&
        display !== "table-cell";
      let separator = "";
      if (block) {
        separator = "\n";
      } else if (display === "table-cell") {
        separator = " ";
      }
      parts.push(separator);
      this.walk(node, parts, { anchors, extraSkip });
      parts.push(separator);
    }
  }

  renderText() {
    const parts = [];
    this.walk(this.formulation, parts);
    return parts
      .join("")
      .split("\n")
      .map(line => line.replace(/\s+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  plainText(element) {
    const parts = [];
    if (element.localName === "option") {
      parts.push(element.textContent);
    } else {
      this.walk(element, parts, { anchors: false, extraSkip: ".answernumber" });
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
}

/**
 * Reads quiz questions in a page and fills in their answers. It also reads
 * the answer controls of any page for a screenshot question, and tells the
 * chat when the page is clicked four times in a row.
 */
export class NativeChatQuizChild extends JSWindowActorChild {
  handleEvent(event) {
    if (
      event.type === "click" &&
      event.isTrusted &&
      event.button === 0 &&
      event.detail === 4
    ) {
      this.contentWindow?.getSelection()?.removeAllRanges();
      this.sendAsyncMessage("NativeChatQuiz:QuadClick");
    }
  }

  receiveMessage(message) {
    switch (message.name) {
      case "NativeChatQuiz:Collect":
        return this.collect();
      case "NativeChatQuiz:Choices":
        return this.collectChoices();
      case "NativeChatQuiz:Choose":
        return this.choose(message.data);
      case "NativeChatQuiz:Apply": {
        const applied = (this.applying ?? Promise.resolve()).then(() =>
          this.apply(message.data)
        );
        this.applying = applied.catch(() => {});
        return applied;
      }
    }
    return undefined;
  }

  collect() {
    this.questions = new Map();
    const found = [];
    let index = 0;
    for (const que of this.document.querySelectorAll(".que")) {
      const formulation = que.querySelector(".formulation");
      if (!formulation) {
        continue;
      }
      index++;
      try {
        const question = new QuestionReader(
          this.contentWindow,
          que,
          formulation,
          index
        ).read();
        if (question) {
          this.questions.set(question.data.key, question);
          found.push(question.data);
        }
      } catch (error) {
        console.error(error);
      }
    }
    return found;
  }

  async apply({ key, answers }) {
    let question = this.questions?.get(key);
    if (!question?.que.isConnected) {
      this.collect();
      question = this.questions.get(key);
    }
    if (!question) {
      return { results: {} };
    }
    const win = this.contentWindow;
    const scroll = [win.scrollX, win.scrollY];
    this.scrolled = false;
    const results = {};
    for (const field of question.fields) {
      const id = field.data.id;
      if (!Object.hasOwn(answers, id)) {
        continue;
      }
      try {
        results[id] = await this.fill(field, answers[id]);
      } catch (error) {
        console.error(error);
        results[id] = false;
      }
    }
    if (this.scrolled) {
      win.scrollTo({ left: scroll[0], top: scroll[1], behavior: "instant" });
    }
    return { results };
  }

  choiceKind(element) {
    const tag = element.localName;
    if (tag === "input") {
      const type = element.type;
      if (type === "radio" || type === "checkbox") {
        return "toggle";
      }
      return TEXT_INPUT_TYPES.has(type) ? "text" : null;
    }
    if (tag === "select") {
      return element.multiple ? null : "select";
    }
    if (tag === "textarea" || element.isContentEditable) {
      return element.parentElement?.isContentEditable ? null : "text";
    }
    return "toggle";
  }

  choiceLabel(element) {
    const doc = this.document;
    const text = node => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    const labelled = element
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map(id => text(doc.getElementById(id)))
      .join(" ")
      .trim();
    const label =
      element.getAttribute("aria-label") ||
      labelled ||
      text(element.labels?.[0]) ||
      text(element.closest("label")) ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      (element.localName.includes("-") || element.getAttribute("role")
        ? text(element)
        : "") ||
      element.getAttribute("name") ||
      "";
    return label.slice(0, MAX_LABEL_LENGTH);
  }

  choiceTarget(element) {
    const visible = node => {
      const rect = node?.getBoundingClientRect();
      return (
        rect?.width >= 4 &&
        rect.height >= 4 &&
        node.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      );
    };
    if (visible(element)) {
      return element;
    }
    const label = element.labels?.[0] ?? element.closest("label");
    return visible(label) ? label : null;
  }

  isChecked(element) {
    if (element.localName === "input") {
      return element.checked;
    }
    return ["aria-checked", "aria-selected", "aria-pressed"].some(
      name => element.getAttribute(name) === "true"
    );
  }

  /**
   * Lists the answer controls visible in the viewport, with where they are,
   * so they can be labelled in a screenshot.
   *
   * @returns {object} The controls and the viewport size in CSS pixels.
   */
  collectChoices() {
    const win = this.contentWindow;
    const width = win.innerWidth;
    const height = win.innerHeight;
    this.choices = new Map();
    const choices = [];
    for (const element of this.document.querySelectorAll(CHOICE_SELECTOR)) {
      if (choices.length >= MAX_CHOICES) {
        break;
      }
      const kind = this.choiceKind(element);
      if (
        !kind ||
        element.disabled ||
        element.readOnly ||
        element.getAttribute("aria-disabled") === "true"
      ) {
        continue;
      }
      const target = this.choiceTarget(element);
      const rect = target?.getBoundingClientRect();
      if (
        !rect ||
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= width ||
        rect.top >= height
      ) {
        continue;
      }
      const id = `F${choices.length + 1}`;
      const choice = {
        id,
        kind,
        label: this.choiceLabel(element),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
      if (kind === "toggle") {
        choice.checked = this.isChecked(element);
        choice.multiple =
          element.type === "checkbox" ||
          /checkbox/.test(element.getAttribute("role") ?? "");
      } else if (kind === "select") {
        choice.options = Array.from(element.options, option =>
          option.textContent.replace(/\s+/g, " ").trim()
        );
      }
      this.choices.set(id, { element, target, kind });
      choices.push(choice);
    }
    return { choices, width, height };
  }

  activate(entry) {
    const { element, target } = entry;
    element.click();
    if (!this.isChecked(element) && target !== element) {
      target.click();
    }
    if (this.isChecked(element)) {
      return;
    }
    const win = this.contentWindow;
    const rect = target.getBoundingClientRect();
    const position = {
      bubbles: true,
      cancelable: true,
      view: win,
      button: 0,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
    };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const EventType = type.startsWith("pointer")
        ? win.PointerEvent
        : win.MouseEvent;
      target.dispatchEvent(new EventType(type, position));
    }
    target.dispatchEvent(new win.MouseEvent("click", position));
  }

  /**
   * Sets the answer chosen by the model without focusing anything, so the
   * page shows no focus ring.
   *
   * @param {object} answer
   * @param {string[]} answer.select The ids of the controls to turn on.
   * @param {object} answer.type Text to enter, by control id.
   * @param {object} answer.choose The option index to pick, by control id.
   * @returns {string[]} The ids of the controls that were changed.
   */
  choose({ select = [], type = {}, choose = {} }) {
    const done = [];
    const entry = id => {
      const found = this.choices?.get(id);
      return found?.element.isConnected ? found : null;
    };
    for (const id of select) {
      const found = entry(id);
      if (found?.kind !== "toggle") {
        continue;
      }
      if (!this.isChecked(found.element)) {
        this.activate(found);
      }
      if (this.isChecked(found.element)) {
        done.push(id);
      }
    }
    for (const [id, text] of Object.entries(type)) {
      const found = entry(id);
      if (found?.kind !== "text") {
        continue;
      }
      const { element } = found;
      if (element.isContentEditable) {
        element.textContent = text;
        this.fire(element, "input");
      } else {
        element.setUserInput(text);
        this.fire(element, "change");
      }
      done.push(id);
    }
    for (const [id, index] of Object.entries(choose)) {
      const found = entry(id);
      const option = found?.kind === "select" && found.element.options[index];
      if (!option) {
        continue;
      }
      found.element.value = option.value;
      option.selected = true;
      this.fire(found.element, "input");
      this.fire(found.element, "change");
      done.push(id);
    }
    return done;
  }

  fill(field, value) {
    switch (field.data.kind) {
      case "choice":
        return this.fillChoices(field.inputs, [value], true);
      case "choices":
        return this.fillChoices(field.inputs, value, false);
      case "select":
        return this.fillSelect(field, value);
      case "text":
        return this.setValue(field.input, value);
      case "essay":
        return this.fillEssay(field, value);
      case "drop":
        return this.fillDrop(field, value);
      case "order":
        return this.fillOrder(field, value);
      case "points":
        return this.fillPoints(field, value);
    }
    return false;
  }

  fire(element, type) {
    const win = this.contentWindow;
    const event =
      type === "input"
        ? new win.InputEvent(type, {
            bubbles: true,
            inputType: "insertReplacementText",
          })
        : new win.Event(type, { bubbles: true });
    element.dispatchEvent(event);
  }

  press(element, key, code, keyCode) {
    const win = this.contentWindow;
    element.focus({ preventScroll: true });
    for (const type of ["keydown", "keyup"]) {
      element.dispatchEvent(
        new win.KeyboardEvent(type, {
          key,
          code,
          keyCode,
          which: keyCode,
          bubbles: true,
          cancelable: true,
        })
      );
    }
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async waitFor(condition, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (condition()) {
        return true;
      }
      await this.delay(25);
    }
    return condition();
  }

  fillChoices(inputs, indexes, single) {
    const wanted = new Set(indexes);
    inputs.forEach((input, index) => {
      const checked = wanted.has(index);
      if (input.checked === checked || (single && !checked)) {
        return;
      }
      input.click();
      if (input.checked !== checked) {
        input.checked = checked;
        this.fire(input, "change");
      }
    });
    return inputs.every(
      (input, index) =>
        input.checked === wanted.has(index) || (single && !wanted.has(index))
    );
  }

  fillSelect(field, index) {
    const option = field.optionElements[index];
    if (!option) {
      return false;
    }
    field.select.value = option.value;
    option.selected = true;
    this.fire(field.select, "input");
    this.fire(field.select, "change");
    return field.select.value === option.value;
  }

  setValue(element, text) {
    element.focus({ preventScroll: true });
    element.value = text;
    this.fire(element, "input");
    this.fire(element, "change");
    element.blur();
    return element.value === text;
  }

  writeEditable(root, text) {
    const doc = root.ownerDocument;
    const paragraphs = text.split(/\n+/).map(line => {
      const paragraph = doc.createElement("p");
      paragraph.textContent = line;
      return paragraph;
    });
    root.replaceChildren(...paragraphs);
    this.fire(root, "input");
  }

  fillEssay(field, text) {
    if (field.frame || field.editable) {
      const root = field.editable ?? field.frame.contentDocument?.body;
      if (!root) {
        return false;
      }
      this.writeEditable(root, text);
      if (field.textarea) {
        const html = text
          .split(/\n+/)
          .map(
            line =>
              `<p>${line
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")}</p>`
          )
          .join("");
        field.textarea.value = html;
        this.fire(field.textarea, "change");
      }
      return true;
    }
    if (field.textarea) {
      return this.setValue(field.textarea, text);
    }
    return false;
  }

  async fillDrop(field, choice) {
    const { input, drop } = field;
    const root = drop.closest(".formulation") ?? drop.ownerDocument;
    const target = String(choice);
    let canGoBack = true;
    for (let i = 0; i < field.itemCount + 2 && input.value !== target; i++) {
      const before = input.value;
      const current = Number(before) || 0;
      const back =
        canGoBack &&
        (current ? current > choice : field.itemCount - choice + 1 < choice);
      if (back) {
        this.press(drop, "ArrowLeft", "ArrowLeft", 37);
      } else {
        this.press(drop, " ", "Space", 32);
      }
      if (!(await this.waitFor(() => input.value !== before, 1500))) {
        if (!back) {
          break;
        }
        canGoBack = false;
      }
      await this.waitFor(() => !root.querySelector(".beingdragged"), 1500);
    }
    if (input.value !== target) {
      input.value = target;
      this.fire(input, "change");
    }
    drop.blur();
    return input.value === target;
  }

  fillOrder(field, order) {
    const { list, input, itemElements } = field;
    const current = () => [
      ...list.querySelectorAll(":scope > li.sortableitem"),
    ];
    const wanted = order.map(index => itemElements[index]);
    wanted.forEach((item, position) => {
      let index = current().indexOf(item);
      for (let guard = wanted.length; index > position && guard > 0; guard--) {
        item.querySelector('[data-action="move-backward"]')?.click();
        const next = current().indexOf(item);
        if (next >= index) {
          break;
        }
        index = next;
      }
    });
    if (current().some((item, position) => item !== wanted[position])) {
      wanted.forEach(item => list.append(item));
    }
    const ids = wanted.map(item => item.id).join(",");
    if (input.value !== ids) {
      input.value = ids;
      this.fire(input, "change");
    }
    return input.value === ids;
  }

  async fillPoints(field, points) {
    const { input, area, choice } = field;
    for (const marker of area.querySelectorAll(
      `.droparea .marker.choice${choice}:not(.dragplaceholder)`
    )) {
      this.press(marker, "Escape", "Escape", 27);
    }
    await this.waitFor(() => !input.value, 500);
    if (!input.value) {
      for (const point of points) {
        const home = area.querySelector(
          `.draghomes .marker.choice${choice}:not(.dragplaceholder)`
        );
        if (!home || !(await this.dragMarker(field, home, point))) {
          break;
        }
      }
    }
    const placed = parseCoords(input.value);
    const matches =
      placed.length === points.length &&
      points.every(([x, y]) =>
        placed.some(
          ([px, py]) => Math.abs(px - x) <= 3 && Math.abs(py - y) <= 3
        )
      );
    if (!matches) {
      input.value = points.map(point => point.join(",")).join(";");
      this.fire(input, "change");
    }
    return true;
  }

  async dragMarker(field, home, [x, y]) {
    const win = this.contentWindow;
    const { image, input } = field;
    field.area.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: "instant",
    });
    this.scrolled = true;
    await this.delay(50);
    const marker = home.getBoundingClientRect();
    const picture = image.getBoundingClientRect();
    if (!marker.width || !image.naturalWidth) {
      return false;
    }
    const ratio = image.clientWidth / image.naturalWidth;
    const grabX = marker.left + Math.min(5, marker.width / 2);
    const grabY = marker.top + Math.min(5, marker.height / 2);
    const targetX =
      picture.left + image.clientLeft + x * ratio + (grabX - marker.left);
    const targetY =
      picture.top + image.clientTop + y * ratio + (grabY - marker.top);
    const before = input.value;
    win.synthesizeMouseEvent("mousemove", grabX, grabY, { buttons: 0 });
    win.synthesizeMouseEvent("mousedown", grabX, grabY, { button: 0 });
    const steps = 8;
    for (let step = 1; step <= steps; step++) {
      win.synthesizeMouseEvent(
        "mousemove",
        grabX + ((targetX - grabX) * step) / steps,
        grabY + ((targetY - grabY) * step) / steps,
        { buttons: 1 }
      );
      await this.delay(16);
    }
    win.synthesizeMouseEvent("mouseup", targetX, targetY, { button: 0 });
    return this.waitFor(() => input.value !== before, 1500);
  }
}
