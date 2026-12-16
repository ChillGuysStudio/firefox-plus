/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import {
  PROVIDERS,
  PROVIDER_DEFAULT_MODELS,
  buildRequest,
  getOpenAICompatibleModels,
  getOpenCodeModels,
  getOpenCodeV2Models,
  isOpenCodeProvider,
  modelAcceptsImages,
  modelInputs,
  pairOpenCodeV2,
  parseOpenCodePairLink,
  requestReply,
  resetOpenCodeSessions,
} from "moz-src:///browser/components/nativechat/NativeChatProvider.sys.mjs";
import {
  APPEARANCE_PREF,
  DEFAULT_ANSWER_OVERLAY,
  DEFAULT_APPEARANCE,
  HISTORY_TOPIC,
  NativeChatStore,
  trimMessages,
} from "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs";
import {
  MAX_ATTACHMENT_SIZE,
  importAttachment,
} from "moz-src:///browser/components/nativechat/NativeChatAttachments.sys.mjs";
import {
  capturePage,
  SCREENSHOT_PROMPT,
} from "moz-src:///browser/components/nativechat/NativeChatScreenshot.sys.mjs";
import {
  QUICK_ANSWER_PROMPT,
  QUICK_ANSWER_SYSTEM_PROMPT,
  SELECT_SYSTEM_PROMPT,
  buildSelectPrompt,
  describeSelection,
  parseSelectReply,
} from "moz-src:///browser/components/nativechat/NativeChatSelect.sys.mjs";
import {
  AUTOFILL_SYSTEM_PROMPT,
  QUIZ_ACTOR,
  collectQuestions,
  describeAnswers,
  solveQuestion,
} from "moz-src:///browser/components/nativechat/NativeChatQuiz.sys.mjs";

const QUIZ_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 120000;
const MAX_ERROR_LENGTH = 300;
const STOPPING_STATUSES = new Set([401, 403, 429]);

/**
 * Describes a file from a drop or a paste for NativeChat.addFiles.
 *
 * @param {File} file
 * @returns {object}
 */
function domFile(file) {
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  };
}

/**
 * Describes a file from the file picker for NativeChat.addFiles.
 *
 * @param {nsIFile} file
 * @returns {object}
 */
function localFile(file) {
  let type = "";
  try {
    type = Cc["@mozilla.org/mime;1"]
      .getService(Ci.nsIMIMEService)
      .getTypeFromFile(file);
  } catch {}
  return {
    name: file.leafName,
    type,
    size: file.fileSize,
    read: () => IOUtils.read(file.path),
  };
}

async function mapLimited(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

/** Manages a floating chat in browser chrome, independently of web content. */
export class NativeChat {
  constructor(window) {
    this.window = window;
    this.document = window.document;
    this.isPrivate = PrivateBrowsingUtils.isWindowPrivate(window);
    this.messages = [];
    this.pending = [];
    this.position = NativeChatStore.getPosition();
    this.answerPosition = NativeChatStore.getAnswerPosition();
    this.answerDrag = null;
    this.answerSuppressClick = false;
    this.answerBannerVisible = false;
    this.answerBannerPreview = false;
    this.answerDismissController = null;
    this.answerWatchedGlobals = [];
    this.abortController = null;
    this.destroyed = false;
    this.ready = this.init();
  }

  element(name) {
    return this.document.getElementById(`native-chat-${name}`);
  }

  async init() {
    this.listeners = new this.window.AbortController();
    const listen = (target, type, callback, options = {}) => {
      target.addEventListener(type, callback, {
        ...options,
        signal: this.listeners.signal,
      });
    };
    listen(this.window, "unload", () => this.destroy(), { once: true });
    listen(this.element("launcher"), "click", () => {
      if (!this.suppressClick) {
        this.toggle();
      }
      this.suppressClick = false;
    });
    listen(this.element("launcher"), "pointerdown", event =>
      this.startDrag(event)
    );
    listen(this.element("launcher"), "pointermove", event =>
      this.moveDrag(event)
    );
    listen(this.element("launcher"), "pointerup", event => this.endDrag(event));
    listen(this.element("launcher"), "pointercancel", () => this.cancelDrag());
    listen(this.element("launcher"), "lostpointercapture", () =>
      this.cancelDrag()
    );
    listen(this.element("answer-banner"), "click", event => {
      if (this.answerSuppressClick) {
        this.answerSuppressClick = false;
        event.stopPropagation();
        return;
      }
      this.hideAnswerOverlay();
    });
    listen(this.element("answer-banner"), "pointerdown", event =>
      this.startAnswerDrag(event)
    );
    listen(this.element("answer-banner"), "pointermove", event =>
      this.moveAnswerDrag(event)
    );
    listen(this.element("answer-banner"), "pointerup", event =>
      this.endAnswerDrag(event)
    );
    listen(this.element("answer-banner"), "pointercancel", () =>
      this.cancelAnswerDrag()
    );
    listen(this.element("answer-banner"), "lostpointercapture", () =>
      this.cancelAnswerDrag()
    );
    listen(this.element("close"), "click", () => this.close());
    listen(this.element("new"), "click", () => this.clear());
    listen(this.element("stop"), "click", () => this.stop());
    listen(this.element("screenshot"), "click", () =>
      this.send({ screenshot: true })
    );
    listen(this.element("autofill"), "click", () => this.autofill());
    listen(this.element("attach"), "click", () => this.pickFiles());
    listen(
      this.element("panel"),
      "dragover",
      event => {
        if (event.dataTransfer?.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      },
      { capture: true }
    );
    listen(
      this.element("panel"),
      "drop",
      event => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length) {
          event.preventDefault();
          event.stopPropagation();
          this.addFiles(files.map(domFile));
        }
      },
      { capture: true }
    );
    listen(this.element("input"), "paste", event => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length) {
        event.preventDefault();
        this.addFiles(files.map(domFile));
      }
    });
    listen(this.element("setup"), "click", () => this.toggleSettings());
    listen(this.element("reset-position"), "click", () => this.resetPosition());
    listen(this.element("hide-button"), "change", () => {
      NativeChatStore.saveHideButton(this.element("hide-button").checked);
    });
    for (const name of ["chatOpacity", "buttonOpacity"]) {
      const id = name === "chatOpacity" ? "chat-opacity" : "button-opacity";
      listen(this.element(id), "input", () => {
        NativeChatStore.saveAppearance({
          [name]: Number(this.element(id).value),
        });
      });
    }
    listen(this.element("quad-click"), "change", () => {
      NativeChatStore.saveQuickAnswerSettings({
        quadClick: this.element("quad-click").checked,
      });
    });
    listen(this.element("auto-select"), "change", () => {
      NativeChatStore.saveQuickAnswerSettings({
        autoSelect: this.element("auto-select").checked,
      });
    });
    listen(this.element("select-on-hover"), "change", () => {
      NativeChatStore.saveSelectOnHover(
        this.element("select-on-hover").checked
      );
    });
    listen(this.element("show-answer-overlay"), "change", () => {
      const enabled = this.element("show-answer-overlay").checked;
      NativeChatStore.saveQuickAnswerSettings({ showAnswerOverlay: enabled });
      if (enabled) {
        this.showAnswerPreview();
      } else if (this.answerBannerPreview) {
        this.hideAnswerOverlay();
      }
    });
    listen(this.element("answer-opacity"), "input", () => {
      NativeChatStore.saveAnswerOverlay({
        opacity: Number(this.element("answer-opacity").value),
      });
      if (!this.element("settings").hidden && !this.answerBannerVisible) {
        this.showAnswerPreview();
      }
    });
    listen(this.element("answer-color"), "input", () => {
      NativeChatStore.saveAnswerOverlay({
        color: this.element("answer-color").value,
      });
      if (!this.element("settings").hidden && !this.answerBannerVisible) {
        this.showAnswerPreview();
      }
    });
    listen(this.element("answer-color-reset"), "click", () => {
      NativeChatStore.saveAnswerOverlay({ color: "" });
      if (!this.element("settings").hidden && !this.answerBannerVisible) {
        this.showAnswerPreview();
      }
    });
    const modelSelect = this.element("model");
    if (modelSelect) {
      const originalValueDesc = Object.getOwnPropertyDescriptor(
        this.window.HTMLSelectElement.prototype,
        "value"
      );
      Object.defineProperty(modelSelect, "value", {
        get() {
          return originalValueDesc.get.call(this);
        },
        set(val) {
          if (
            typeof val === "string" &&
            val &&
            !Array.from(this.options).some(opt => opt.value === val)
          ) {
            const opt = this.ownerDocument.createElementNS(
              "http://www.w3.org/1999/xhtml",
              "option"
            );
            opt.value = val;
            opt.textContent = val;
            this.append(opt);
          }
          originalValueDesc.set.call(this, val);
        },
        configurable: true,
      });
    }
    listen(this.element("model"), "change", () => {
      this.updateProviderFields();
      this.autoSaveSettings();
    });
    listen(this.element("model"), "input", () => {
      this.updateProviderFields();
      this.autoSaveSettings();
    });
    listen(this.element("composer"), "submit", event => {
      event.preventDefault();
      this.send();
    });
    listen(this.element("input"), "keydown", event => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.send();
      }
    });
    listen(this.element("overlay"), "keydown", event => {
      if (
        event.key === "Escape" &&
        !event.isComposing &&
        !this.element("panel").hidden
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    });
    listen(this.element("settings-toggle"), "click", () =>
      this.toggleSettings()
    );
    listen(this.element("settings"), "submit", event => {
      event.preventDefault();
      this.autoSaveSettings();
    });
    listen(this.element("provider"), "change", async () => {
      this.element("endpoint").value =
        PROVIDERS[this.element("provider").value];
      this.element("model").value = "";
      this.updateProviderFields();
      await this.loadKey();
      await this.loadModels();
      await this.autoSaveSettings();
    });
    listen(this.element("endpoint"), "change", async () => {
      const paired = await this.maybePairFromInput();
      if (!paired) {
        await this.loadKey();
      }
      await this.loadModels();
      await this.autoSaveSettings();
    });
    listen(this.element("endpoint"), "input", async () => {
      await this.autoSaveSettings();
    });
    listen(this.element("key"), "change", async () => {
      await this.maybePairFromInput();
      await this.loadModels();
      await this.autoSaveSettings();
    });
    listen(this.element("key"), "input", async () => {
      await this.autoSaveSettings();
    });
    listen(
      this.document.getElementById("cmd_nativeChatToggle"),
      "command",
      () => this.toggle()
    );
    listen(this.document.getElementById("cmd_nativeChatHide"), "command", () =>
      this.toggleHidden()
    );
    listen(
      this.document.getElementById("cmd_nativeChatScreenshot"),
      "command",
      () => this.send({ screenshot: true })
    );
    listen(
      this.document.getElementById("cmd_nativeChatResetPosition"),
      "command",
      () => this.resetPosition()
    );
    listen(
      this.document.getElementById("cmd_nativeChatAutofill"),
      "command",
      () => this.autofill()
    );
    listen(this.document.getElementById("cmd_nativeChatReset"), "command", () =>
      this.reset()
    );
    listen(
      this.document.getElementById("cmd_nativeChatSnapSelect"),
      "command",
      () => this.snapAndSelect()
    );
    listen(
      this.window,
      "keydown",
      event => {
        if (
          event.isTrusted &&
          !event.repeat &&
          event.code === "KeyR" &&
          event.altKey &&
          event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.resetPosition();
        }
      },
      { capture: true }
    );

    this.resizeObserver = new this.window.ResizeObserver(() => this.layout());
    this.resizeObserver.observe(
      this.document.getElementById("tabbrowser-tabbox")
    );
    this.resizeObserver.observe(this.element("panel"));
    listen(this.window, "resize", () => this.layout());
    listen(this.window, "fullscreen", () => this.layout());
    listen(this.document, "fullscreenchange", () => this.layout());
    this.chromeObserver = new this.window.MutationObserver(() => this.layout());
    this.chromeObserver.observe(this.document.documentElement, {
      attributes: true,
      attributeFilter: [
        "inDOMFullscreen",
        "fullscreenNavToolboxHidden",
        "sidebar-positionend",
      ],
    });
    if (!this.isPrivate) {
      Services.obs.addObserver(this, HISTORY_TOPIC);
    }
    Services.prefs.addObserver(APPEARANCE_PREF, this);
    this.applyAppearance();
    this.applyHideButton();
    this.applyQuickAnswerSettings();
    this.applyAnswerOverlay();
    this.updateProviderLabel();
    this.element("private").hidden = !this.isPrivate;
    this.layout();
    try {
      if (!this.isPrivate) {
        this.messages = await NativeChatStore.loadHistory();
      }
      if (!this.destroyed) {
        this.renderMessages();
      }
    } catch {
      this.status("native-chat-storage-error", true);
    }
  }

  async observe(subject, topic, data) {
    if (topic === "nsPref:changed") {
      if (
        [
          "browser.nativeChat.chatOpacity",
          "browser.nativeChat.buttonOpacity",
        ].includes(data)
      ) {
        this.applyAppearance();
      }
      if (data === "browser.nativeChat.hideButton") {
        this.applyHideButton();
      }
      if (
        [
          "browser.nativeChat.quadClick",
          "browser.nativeChat.autoSelect",
          "browser.nativeChat.selectOnHover",
          "browser.nativeChat.showAnswerOverlay",
        ].includes(data)
      ) {
        this.applyQuickAnswerSettings();
      }
      if (
        [
          "browser.nativeChat.answerOpacity",
          "browser.nativeChat.answerColor",
        ].includes(data)
      ) {
        this.applyAnswerOverlay();
      }
      if (data === "browser.nativeChat.answerPosition") {
        this.answerPosition = NativeChatStore.getAnswerPosition();
        this.layoutBanner();
      }
      if (
        data === "browser.nativeChat.model" ||
        data === "browser.nativeChat.provider"
      ) {
        this.updateProviderLabel();
      }
      return;
    }
    if (data === "reset") {
      this.stop();
    }
    if (!this.abortController) {
      this.messages = await NativeChatStore.loadHistory();
      if (!this.destroyed) {
        this.renderMessages();
      }
    }
  }

  layout() {
    if (this.destroyed) {
      return;
    }
    this.layoutBanner();
    if (this.isHidden) {
      return;
    }
    const bounds = this.document
      .getElementById("tabbrowser-tabbox")
      .getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      return;
    }
    const overlay = this.element("overlay");
    Object.assign(overlay.style, {
      left: `${bounds.left}px`,
      top: `${bounds.top}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
    });
    if (!overlay.matches(":popover-open")) {
      overlay.showPopover();
    }
    const launcher = this.element("launcher");
    const maxX = Math.max(0, bounds.width - launcher.offsetWidth);
    const maxY = Math.max(0, bounds.height - launcher.offsetHeight);
    const insetX = Math.min(12, maxX / 2);
    const insetY = Math.min(12, maxY / 2);
    const x =
      insetX + Math.min(1, Math.max(0, this.position.x)) * (maxX - 2 * insetX);
    const y =
      insetY + Math.min(1, Math.max(0, this.position.y)) * (maxY - 2 * insetY);
    launcher.style.left = `${x}px`;
    launcher.style.top = `${y}px`;
    const panel = this.element("panel");
    panel.style.left = `${Math.max(0, Math.min(x + launcher.offsetWidth - panel.offsetWidth, bounds.width - panel.offsetWidth))}px`;
    panel.style.top = `${Math.max(0, Math.min(y > panel.offsetHeight + 8 ? y - panel.offsetHeight - 8 : y + launcher.offsetHeight + 8, bounds.height - panel.offsetHeight))}px`;
  }

  async toggle() {
    await this.ready;
    if (this.destroyed) {
      return;
    }
    if (!this.element("panel").hidden) {
      this.close();
      return;
    }
    await this.open();
  }

  async open() {
    await this.ready;
    if (this.destroyed) {
      return;
    }
    this.isHidden = false;
    if (this.element("panel").hidden) {
      this.previousFocus = this.document.activeElement;
    }
    this.element("panel").hidden = false;
    this.element("launcher").setAttribute("aria-expanded", "true");
    this.layout();
    this.element(
      this.element("settings").hidden ? "input" : "provider"
    ).focus();
  }

  applyAppearance(appearance = NativeChatStore.getAppearance()) {
    this.appearance = appearance;
    const overlay = this.element("overlay");
    overlay.style.setProperty(
      "--opacity-native-chat-panel",
      appearance.chatOpacity / 100
    );
    overlay.style.setProperty(
      "--opacity-native-chat-button",
      appearance.buttonOpacity / 100
    );
    for (const [name, id] of [
      ["chatOpacity", "chat-opacity"],
      ["buttonOpacity", "button-opacity"],
    ]) {
      this.element(id).value = appearance[name];
      this.element(`${id}-value`).textContent = `${appearance[name]}%`;
    }
  }

  applyHideButton(hidden = NativeChatStore.getHideButton()) {
    this.hideButton = hidden;
    const launcher = this.element("launcher");
    if (launcher) {
      launcher.hidden = hidden;
    }
    const checkbox = this.element("hide-button");
    if (checkbox) {
      checkbox.checked = hidden;
    }
    this.layout();
  }

  applyQuickAnswerSettings(
    settings = NativeChatStore.getQuickAnswerSettings()
  ) {
    const quadClick = this.element("quad-click");
    if (quadClick) {
      quadClick.checked = settings.quadClick;
    }
    const autoSelect = this.element("auto-select");
    if (autoSelect) {
      autoSelect.checked = settings.autoSelect;
    }
    const selectOnHover = this.element("select-on-hover");
    if (selectOnHover) {
      selectOnHover.checked = settings.selectOnHover;
      selectOnHover.disabled = !settings.autoSelect;
      selectOnHover.parentElement?.toggleAttribute(
        "data-disabled",
        !settings.autoSelect
      );
    }
    const showOverlay = this.element("show-answer-overlay");
    if (showOverlay) {
      showOverlay.checked = settings.showAnswerOverlay;
    }
    const controls = this.element("answer-overlay-controls");
    if (controls) {
      controls.hidden = !settings.showAnswerOverlay;
    }
  }

  applyAnswerOverlay(overlay = NativeChatStore.getAnswerOverlay()) {
    const banner = this.element("answer-banner");
    if (banner) {
      banner.style.setProperty(
        "--opacity-native-chat-answer",
        overlay.opacity / 100
      );
      if (overlay.color) {
        banner.style.setProperty("--color-native-chat-answer", overlay.color);
      } else {
        banner.style.removeProperty("--color-native-chat-answer");
      }
    }
    const opacityInput = this.element("answer-opacity");
    if (opacityInput) {
      opacityInput.value = overlay.opacity;
      this.element("answer-opacity-value").textContent = `${overlay.opacity}%`;
    }
    const colorInput = this.element("answer-color");
    if (colorInput) {
      colorInput.value = overlay.color || "#15141a";
    }
    const resetButton = this.element("answer-color-reset");
    if (resetButton) {
      resetButton.disabled = !overlay.color;
    }
  }

  layoutBanner() {
    if (this.destroyed || !this.answerBannerVisible) {
      return;
    }
    const bounds = this.document
      .getElementById("tabbrowser-tabbox")
      ?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) {
      return;
    }
    const banner = this.element("answer-banner");
    if (!banner) {
      return;
    }
    banner.hidden = false;
    if (!banner.matches(":popover-open")) {
      banner.showPopover();
    }
    const maxX = Math.max(0, bounds.width - banner.offsetWidth);
    const maxY = Math.max(0, bounds.height - banner.offsetHeight);
    const insetX = Math.min(12, maxX / 2);
    const insetY = Math.min(12, maxY / 2);
    const x =
      insetX +
      Math.min(1, Math.max(0, this.answerPosition.x)) *
        Math.max(0, maxX - 2 * insetX);
    const y =
      insetY +
      Math.min(1, Math.max(0, this.answerPosition.y)) *
        Math.max(0, maxY - 2 * insetY);
    banner.style.left = `${bounds.left + x}px`;
    banner.style.top = `${bounds.top + y}px`;
  }

  clearAnswerDismissWatchers() {
    this.answerDismissController?.abort();
    this.answerDismissController = null;
    for (const windowGlobal of this.answerWatchedGlobals) {
      try {
        windowGlobal
          .getActor(QUIZ_ACTOR)
          .sendAsyncMessage("NativeChatQuiz:WatchDismiss", false);
      } catch {}
    }
    this.answerWatchedGlobals = [];
  }

  showAnswerOverlay(
    text,
    { preview = false, browser = this.window.gBrowser.selectedBrowser } = {}
  ) {
    if (this.destroyed || !text) {
      return;
    }
    this.clearAnswerDismissWatchers();
    this.element("answer-text").textContent = text;
    this.answerBannerVisible = true;
    this.answerBannerPreview = preview;
    this.layoutBanner();

    const controller = new this.window.AbortController();
    this.answerDismissController = controller;
    const banner = this.element("answer-banner");
    const settings = this.element("settings");
    this.window.addEventListener(
      "click",
      event => {
        if (!event.isTrusted || event.button !== 0 || event.detail < 1) {
          return;
        }
        const path = event.composedPath();
        if (path.includes(banner)) {
          return;
        }
        if (this.answerSuppressClick) {
          this.answerSuppressClick = false;
          return;
        }
        if (settings && !settings.hidden && path.includes(settings)) {
          return;
        }
        this.hideAnswerOverlay();
      },
      { capture: true, signal: controller.signal }
    );

    const contexts =
      browser?.browsingContext?.getAllBrowsingContextsInSubtree() ?? [];
    for (const context of contexts) {
      const windowGlobal = context.currentWindowGlobal;
      if (!windowGlobal) {
        continue;
      }
      try {
        windowGlobal
          .getActor(QUIZ_ACTOR)
          .sendAsyncMessage("NativeChatQuiz:WatchDismiss", true);
        this.answerWatchedGlobals.push(windowGlobal);
      } catch {}
    }
  }

  async showAnswerPreview() {
    const text = await this.document.l10n.formatValue(
      "native-chat-answer-preview"
    );
    if (!this.destroyed && !this.element("settings").hidden) {
      this.showAnswerOverlay(text, { preview: true });
    }
  }

  hideAnswerOverlay() {
    this.clearAnswerDismissWatchers();
    this.answerBannerVisible = false;
    this.answerBannerPreview = false;
    this.answerDrag = null;
    this.answerSuppressClick = false;
    const banner = this.element("answer-banner");
    if (!banner) {
      return;
    }
    banner.hidden = true;
    if (banner.matches(":popover-open")) {
      banner.hidePopover();
    }
  }

  startAnswerDrag(event) {
    if (event.button !== 0) {
      return;
    }
    this.answerSuppressClick = false;
    this.answerDrag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      position: { ...this.answerPosition },
    };
    this.element("answer-banner").setPointerCapture(event.pointerId);
  }

  moveAnswerDrag(event) {
    if (this.answerDrag?.id !== event.pointerId) {
      return;
    }
    const dx = event.clientX - this.answerDrag.x;
    const dy = event.clientY - this.answerDrag.y;
    if (!this.answerSuppressClick && Math.hypot(dx, dy) < 4) {
      return;
    }
    this.answerSuppressClick = true;
    const bounds = this.document
      .getElementById("tabbrowser-tabbox")
      .getBoundingClientRect();
    const banner = this.element("answer-banner");
    this.answerPosition = {
      x: Math.min(
        1,
        Math.max(
          0,
          this.answerDrag.position.x +
            dx / Math.max(1, bounds.width - banner.offsetWidth - 24)
        )
      ),
      y: Math.min(
        1,
        Math.max(
          0,
          this.answerDrag.position.y +
            dy / Math.max(1, bounds.height - banner.offsetHeight - 24)
        )
      ),
    };
    this.layoutBanner();
  }

  endAnswerDrag(event) {
    if (this.answerDrag?.id !== event.pointerId) {
      return;
    }
    if (this.answerSuppressClick && !this.isPrivate) {
      NativeChatStore.saveAnswerPosition(this.answerPosition);
    }
    this.element("answer-banner").releasePointerCapture(event.pointerId);
    this.answerDrag = null;
  }

  cancelAnswerDrag() {
    this.answerDrag = null;
  }

  updateProviderFields() {
    const provider = this.element("provider")?.value;
    const model = this.element("model");
    const isOpenCode = isOpenCodeProvider(provider);
    if (model) {
      model.required = !isOpenCode;
    }
    const endpointLabel = this.element("endpoint-label");
    const keyLabel = this.element("key-label");
    if (endpointLabel) {
      let l10nId = "native-chat-endpoint";
      if (provider === "opencode") {
        l10nId = "native-chat-opencode-endpoint";
      } else if (provider === "opencode-v2") {
        l10nId = "native-chat-opencode-v2-endpoint";
      }
      this.document.l10n.setAttributes(endpointLabel, l10nId);
    }
    if (keyLabel) {
      let l10nId = "native-chat-key";
      if (provider === "opencode") {
        l10nId = "native-chat-opencode-key";
      } else if (provider === "opencode-v2") {
        l10nId = "native-chat-opencode-v2-key";
      }
      this.document.l10n.setAttributes(keyLabel, l10nId);
    }
  }

  createOption(value, label) {
    const option = this.document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "option"
    );
    option.value = value;
    option.textContent = label;
    return option;
  }

  async loadModels(savedModel = null) {
    const provider = this.element("provider")?.value;
    const endpoint = this.element("endpoint")?.value;
    const modelSelect = this.element("model");
    if (!modelSelect) {
      return;
    }

    const currentSelected =
      savedModel !== null ? savedModel : modelSelect.value;

    let models = (PROVIDER_DEFAULT_MODELS[provider] || []).map(m => ({
      ...m,
    }));

    if (isOpenCodeProvider(provider)) {
      if (modelSelect.options.length === 0) {
        modelSelect.replaceChildren(
          this.createOption("", "Server default model")
        );
      }
      if (endpoint) {
        try {
          const key = await NativeChatStore.getKey(endpoint);
          const data =
            provider === "opencode"
              ? await getOpenCodeModels(endpoint, key)
              : await getOpenCodeV2Models(endpoint, key);
          if (
            !this.destroyed &&
            this.element("provider")?.value === provider &&
            this.element("endpoint")?.value === endpoint &&
            Array.isArray(data?.models) &&
            data.models.length
          ) {
            models = [
              { value: "", label: "Server default model" },
              ...data.models,
            ];
          }
        } catch {}
      }
    } else if (["custom", "openai"].includes(provider) && endpoint) {
      try {
        const key = await NativeChatStore.getKey(endpoint);
        const fetched = await getOpenAICompatibleModels(endpoint, key);
        if (
          !this.destroyed &&
          this.element("provider")?.value === provider &&
          fetched.length
        ) {
          models = fetched;
        }
      } catch {}
    }

    if (this.destroyed || this.element("provider")?.value !== provider) {
      return;
    }

    const fragment = this.document.createDocumentFragment();
    let hasSelected = false;
    for (const item of models) {
      const opt = this.createOption(item.value, item.label);
      if (item.value === currentSelected) {
        opt.selected = true;
        hasSelected = true;
      }
      fragment.append(opt);
    }

    if (currentSelected && !models.some(m => m.value === currentSelected)) {
      const customOpt = this.createOption(currentSelected, currentSelected);
      customOpt.selected = true;
      hasSelected = true;
      fragment.append(customOpt);
    }

    modelSelect.replaceChildren(fragment);
    if (hasSelected && currentSelected !== null) {
      modelSelect.value = currentSelected;
    } else if (models.length && currentSelected === null) {
      modelSelect.value = models[0].value;
    }
    this.updateProviderFields();
  }

  async maybePairFromInput() {
    const provider = this.element("provider")?.value;
    if (provider !== "opencode-v2") {
      return false;
    }
    const endpointInput = this.element("endpoint");
    const keyInput = this.element("key");
    const endpointPair = parseOpenCodePairLink(endpointInput?.value);
    const keyPair = parseOpenCodePairLink(keyInput?.value);
    let pairCandidate = null;
    if (endpointPair) {
      pairCandidate = endpointInput.value;
    } else if (keyPair) {
      pairCandidate = keyInput.value;
    }
    if (pairCandidate) {
      try {
        const paired = await pairOpenCodeV2(pairCandidate);
        if (paired && !this.destroyed) {
          endpointInput.value = paired.baseUrl;
          keyInput.value = paired.password;
          return true;
        }
      } catch (error) {
        this.showError(error);
      }
    }
    return false;
  }

  updateProviderLabel() {
    const settings = NativeChatStore.getSettings();
    const model = settings.model;
    const label = this.element("model-label");
    if (model) {
      label.removeAttribute("data-l10n-id");
      label.textContent = model;
    } else if (isOpenCodeProvider(settings.provider)) {
      this.document.l10n.setAttributes(
        label,
        "native-chat-server-default-model"
      );
    } else {
      this.document.l10n.setAttributes(label, "native-chat-not-configured");
    }
    this.element("setup").hidden =
      !!model || isOpenCodeProvider(settings.provider);
  }

  async resetPosition() {
    await this.ready;
    if (this.destroyed) {
      return;
    }
    this.position = { x: 1, y: 1 };
    this.answerPosition = { ...DEFAULT_ANSWER_OVERLAY.position };
    this.drag = null;
    this.answerDrag = null;
    this.isHidden = false;
    if (this.isPrivate) {
      this.applyAppearance({
        ...this.appearance,
        buttonOpacity: DEFAULT_APPEARANCE.buttonOpacity,
      });
      this.applyHideButton(false);
    } else {
      NativeChatStore.savePosition(this.position);
      NativeChatStore.saveAnswerPosition(this.answerPosition);
      NativeChatStore.saveAppearance({
        buttonOpacity: DEFAULT_APPEARANCE.buttonOpacity,
      });
      NativeChatStore.saveHideButton(false);
    }
    this.layout();
    this.element("launcher").focus({ preventScroll: true });
    this.status("native-chat-position-reset");
  }

  close() {
    if (!this.element("settings").hidden) {
      this.autoSaveSettings();
    }
    if (this.answerBannerPreview) {
      this.hideAnswerOverlay();
    }
    this.element("panel").hidden = true;
    this.element("launcher").setAttribute("aria-expanded", "false");
    if (this.previousFocus?.isConnected) {
      this.previousFocus.focus();
    } else {
      this.window.gBrowser.selectedBrowser.focus();
    }
    this.previousFocus = null;
  }

  toggleHidden() {
    this.close();
    this.isHidden = !this.isHidden;
    if (this.isHidden) {
      this.hideAnswerOverlay();
      this.element("overlay").hidePopover();
    } else {
      this.layout();
    }
  }

  startDrag(event) {
    if (event.button !== 0) {
      return;
    }
    this.suppressClick = false;
    this.drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      position: { ...this.position },
    };
    this.element("launcher").setPointerCapture(event.pointerId);
  }

  moveDrag(event) {
    if (this.drag?.id !== event.pointerId) {
      return;
    }
    const dx = event.clientX - this.drag.x;
    const dy = event.clientY - this.drag.y;
    if (!this.suppressClick && Math.hypot(dx, dy) < 4) {
      return;
    }
    this.suppressClick = true;
    const bounds = this.element("overlay").getBoundingClientRect();
    const launcher = this.element("launcher");
    this.position = {
      x: Math.min(
        1,
        Math.max(
          0,
          this.drag.position.x +
            dx / Math.max(1, bounds.width - launcher.offsetWidth - 24)
        )
      ),
      y: Math.min(
        1,
        Math.max(
          0,
          this.drag.position.y +
            dy / Math.max(1, bounds.height - launcher.offsetHeight - 24)
        )
      ),
    };
    this.layout();
  }

  endDrag(event) {
    if (this.drag?.id !== event.pointerId) {
      return;
    }
    if (this.suppressClick && !this.isPrivate) {
      NativeChatStore.savePosition(this.position);
    }
    this.element("launcher").releasePointerCapture(event.pointerId);
    this.drag = null;
  }

  cancelDrag() {
    this.drag = null;
  }

  async toggleSettings() {
    const form = this.element("settings");
    form.hidden = !form.hidden;
    this.element("conversation").hidden = !form.hidden;
    this.element("settings-toggle").setAttribute(
      "aria-expanded",
      String(!form.hidden)
    );
    if (!form.hidden) {
      const settings = NativeChatStore.getSettings();
      for (const name of ["provider", "endpoint"]) {
        this.element(name).value = settings[name];
      }
      this.updateProviderFields();
      await this.loadKey();
      await this.loadModels(settings.model);
      this.element("provider").focus();
    } else {
      if (this.answerBannerPreview) {
        this.hideAnswerOverlay();
      }
      await this.autoSaveSettings();
      this.element("key").value = "";
      this.element("input").focus();
    }
  }

  async loadKey() {
    const endpoint = this.element("endpoint").value;
    this.element("key").value = "";
    try {
      const key = await NativeChatStore.getKey(endpoint);
      if (
        !this.destroyed &&
        !this.element("settings").hidden &&
        endpoint === this.element("endpoint").value
      ) {
        this.element("key").value = key;
      }
    } catch {
      this.status("native-chat-storage-error", true);
    }
  }

  async autoSaveSettings() {
    if (this.destroyed) {
      return;
    }
    await this.maybePairFromInput();
    const settings = Object.fromEntries(
      ["provider", "endpoint", "model"].map(name => [
        name,
        this.element(name)?.value || "",
      ])
    );
    const key = this.element("key")?.value?.trim() || "";
    try {
      const saved = await NativeChatStore.saveSettings(settings, key);
      if (!this.destroyed) {
        if (saved?.endpoint && this.element("endpoint")) {
          this.element("endpoint").value = saved.endpoint;
        }
        if (saved?.key && this.element("key")) {
          this.element("key").value = saved.key;
        }
        this.updateProviderLabel();
      }
    } catch {
      // Ignore validation errors while editing incomplete settings.
    }
  }

  async saveSettings() {
    return this.autoSaveSettings();
  }

  status(id, error = false, args = null) {
    const status = this.element("status");
    status.hidden = !id;
    status.toggleAttribute("data-error", error);
    if (id) {
      this.document.l10n.setAttributes(status, id, args);
    }
  }

  showError(error, fallback = "native-chat-network-error") {
    const known = [
      "native-chat-invalid-endpoint",
      "native-chat-missing-model",
      "native-chat-missing-key",
      "native-chat-empty-response",
      "native-chat-request-error",
      "native-chat-timeout",
      "native-chat-screenshot-error",
      "native-chat-opencode-auth-error",
      "native-chat-opencode-v2-auth-error",
      "native-chat-opencode-v2-pair-error",
      "native-chat-autofill-none",
      "native-chat-storage-error",
    ];
    const detail = error.cause?.message;
    if (error.message === "native-chat-request-error" && detail) {
      this.status("native-chat-provider-error", true, {
        message:
          detail.length > MAX_ERROR_LENGTH
            ? `${detail.slice(0, MAX_ERROR_LENGTH - 1)}…`
            : detail,
      });
      return;
    }
    this.status(
      known.includes(error.message) ? error.message : fallback,
      true,
      error.cause?.status ? { status: error.cause.status } : null
    );
  }

  renderMessages() {
    const container = this.element("messages");
    const fragment = this.document.createDocumentFragment();
    for (const message of this.messages) {
      const article = this.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "article"
      );
      article.dataset.role = message.role;
      const label = this.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "strong"
      );
      this.document.l10n.setAttributes(
        label,
        message.role === "user" ? "native-chat-you" : "native-chat-assistant"
      );
      article.append(label);
      if (message.preview) {
        article.append(this.previewButton(message.preview));
      }
      if (message.content) {
        const text = this.document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "p"
        );
        text.textContent = message.content;
        article.append(text);
      }
      if (message.attachments?.length) {
        article.append(this.fileList(message.attachments));
      }
      fragment.append(article);
    }
    container.replaceChildren(fragment);
    this.element("empty").hidden = !!this.messages.length;
    container.scrollTop = container.scrollHeight;
  }

  previewButton(source) {
    const html = name =>
      this.document.createElementNS("http://www.w3.org/1999/xhtml", name);
    const button = html("button");
    button.type = "button";
    button.className = "native-chat-preview";
    button.setAttribute("aria-expanded", "false");
    this.document.l10n.setAttributes(button, "native-chat-preview");
    const image = html("img");
    image.src = source;
    image.alt = "";
    button.append(image);
    button.addEventListener("click", () => {
      button.setAttribute(
        "aria-expanded",
        String(button.getAttribute("aria-expanded") !== "true")
      );
    });
    return button;
  }

  /**
   * Creates the list of attachment names shown in a message or the composer.
   *
   * @param {object[]} attachments
   * @param {Function} [remove] Called with the index of an attachment when
   *   its remove button is clicked; without it there are no buttons.
   * @returns {Element}
   */
  fileList(attachments, remove = null) {
    const html = name =>
      this.document.createElementNS("http://www.w3.org/1999/xhtml", name);
    const list = html("ul");
    list.className = "native-chat-files";
    this.document.l10n.setAttributes(list, "native-chat-attachments");
    attachments.forEach((attachment, index) => {
      const item = html("li");
      const name = html("span");
      name.textContent = attachment.name;
      item.append(name);
      if (remove) {
        const button = html("button");
        button.type = "button";
        button.className = "native-chat-icon-button";
        this.document.l10n.setAttributes(
          button,
          "native-chat-remove-attachment",
          { name: attachment.name }
        );
        const icon = html("img");
        icon.src = "chrome://browser/content/native-chat-close.svg";
        icon.alt = "";
        button.append(icon);
        button.addEventListener("click", () => remove(index));
        item.append(button);
      }
      list.append(item);
    });
    return list;
  }

  renderPending() {
    const container = this.element("attachments");
    container.hidden = !this.pending.length;
    container.replaceChildren(
      ...(this.pending.length
        ? [
            this.fileList(this.pending, index => {
              this.pending.splice(index, 1);
              this.renderPending();
              this.element("input").focus();
            }),
          ]
        : [])
    );
  }

  async pickFiles() {
    await this.ready;
    if (this.destroyed) {
      return;
    }
    const picker = Cc["@mozilla.org/filepicker;1"].createInstance(
      Ci.nsIFilePicker
    );
    picker.init(
      this.window.browsingContext,
      await this.document.l10n.formatValue("native-chat-attach-title"),
      Ci.nsIFilePicker.modeOpenMultiple
    );
    picker.appendFilters(Ci.nsIFilePicker.filterAll);
    const result = await new Promise(resolve => picker.open(resolve));
    if (result !== Ci.nsIFilePicker.returnOK || this.destroyed) {
      return;
    }
    await this.addFiles(Array.from(picker.files, localFile));
  }

  /**
   * Reads files and adds them to the next message.
   *
   * @param {object[]} files Each with name, type, size, and read(), which
   *   returns the bytes.
   */
  async addFiles(files) {
    await this.ready;
    for (const file of files) {
      if (this.destroyed) {
        return;
      }
      if (file.size > MAX_ATTACHMENT_SIZE) {
        this.status("native-chat-attachment-too-large", true, {
          name: file.name,
        });
        continue;
      }
      try {
        this.pending.push(
          await importAttachment({
            name: file.name,
            type: file.type,
            bytes: await file.read(),
          })
        );
      } catch {
        this.status("native-chat-attachment-error", true, { name: file.name });
      }
    }
    if (!this.destroyed) {
      this.renderPending();
    }
  }

  /**
   * Loads the contents of the attachments in messages, as text or base64.
   *
   * @param {object[]} messages
   * @returns {Promise<object[]>}
   */
  resolveAttachments(messages) {
    const load = async attachment => {
      try {
        const loaded =
          attachment.text !== undefined || attachment.bytes
            ? attachment
            : await NativeChatStore.readAttachment(attachment);
        const { bytes, ...rest } = loaded;
        return bytes ? { ...rest, base64: bytes.toBase64() } : rest;
      } catch {
        return { ...attachment, missing: true };
      }
    };
    return Promise.all(
      messages.map(async message =>
        message.attachments?.length
          ? {
              ...message,
              attachments: await Promise.all(message.attachments.map(load)),
            }
          : message
      )
    );
  }

  async saveAttachments(attachments) {
    if (this.isPrivate) {
      return attachments.map(attachment => ({
        ...attachment,
        id: Services.uuid.generateUUID().toString().slice(1, -1),
      }));
    }
    return Promise.all(
      attachments.map(attachment => NativeChatStore.saveAttachment(attachment))
    );
  }

  saveHistory() {
    this.messages = trimMessages(this.messages);
    this.renderMessages();
    if (!this.isPrivate) {
      NativeChatStore.saveHistory(this.messages);
    }
  }

  appendMessage(message) {
    this.messages = this.isPrivate
      ? trimMessages([...this.messages, message])
      : NativeChatStore.appendMessage(message);
    this.renderMessages();
  }

  setBusy(busy) {
    this.element("send").hidden = busy;
    this.element("stop").hidden = !busy;
    this.element("input").disabled = busy;
    this.element("screenshot").disabled = busy;
    this.element("autofill").disabled = busy;
    this.element("attach").disabled = busy;
    this.element("panel").setAttribute("aria-busy", String(busy));
  }

  async send({ screenshot = false } = {}) {
    const screenshotBrowser = screenshot
      ? this.window.gBrowser.selectedBrowser
      : null;
    const screenshotGlobal =
      screenshotBrowser?.browsingContext?.currentWindowGlobal;
    await this.ready;
    const input = this.element("input");
    const text = input.value.trim();
    const pending = screenshot ? [] : [...this.pending];
    if (
      (!text && !screenshot && !pending.length) ||
      this.abortController ||
      this.destroyed
    ) {
      return;
    }
    if (!screenshot && text === "/reset") {
      input.value = "";
      this.clear();
      return;
    }
    const controller = new this.window.AbortController();
    this.abortController = controller;
    this.setBusy(true);
    try {
      if (screenshot) {
        await this.open();
        if (!this.element("settings").hidden) {
          await this.toggleSettings();
        }
      }
      const settings = NativeChatStore.getSettings();
      const key = await NativeChatStore.getKey(settings.endpoint);
      const history = this.isPrivate
        ? this.messages
        : await NativeChatStore.loadHistory();
      if (this.abortController !== controller || this.destroyed) {
        return;
      }
      const draft = {
        role: "user",
        content: screenshot ? SCREENSHOT_PROMPT : text,
      };
      // Validate before committing the message, so setup errors preserve the draft.
      buildRequest(settings, key, trimMessages([...history, draft]), null);
      let image = null;
      if (screenshot) {
        this.status("native-chat-capturing");
        if (
          screenshotBrowser.browsingContext?.currentWindowGlobal !==
          screenshotGlobal
        ) {
          throw new Error("native-chat-screenshot-error");
        }
        try {
          image = await capturePage(screenshotBrowser, this.window);
        } catch {
          throw new Error("native-chat-screenshot-error");
        }
        if (this.abortController !== controller || this.destroyed) {
          return;
        }
      }
      let saved = [];
      if (pending.length) {
        try {
          saved = await this.saveAttachments(pending);
        } catch {
          throw new Error("native-chat-storage-error");
        }
      }
      const content = screenshot
        ? await this.document.l10n.formatValue("native-chat-screenshot-sent")
        : text;
      if (this.abortController !== controller || this.destroyed) {
        return;
      }
      if (!screenshot) {
        input.value = "";
        this.pending = this.pending.filter(item => !pending.includes(item));
        this.renderPending();
      }
      const sent = { role: "user", content };
      if (saved.length) {
        sent.attachments = saved;
      }
      if (image?.preview) {
        sent.preview = image.preview;
      }
      this.appendMessage(sent);
      if (saved.length) {
        draft.attachments = saved.map((info, index) => ({
          ...pending[index],
          ...info,
        }));
      }
      this.status("native-chat-working");
      const messages = await this.resolveAttachments(
        trimMessages([...history, draft])
      );
      const binary = messages.some(message =>
        message.attachments?.some(item => item.base64)
      );
      const inputs = binary
        ? await modelInputs(settings, key, controller.signal).catch(() => null)
        : null;
      if (this.abortController !== controller || this.destroyed) {
        return;
      }
      const timeout = this.window.setTimeout(
        () => controller.abort(new Error("native-chat-timeout")),
        120000
      );
      let reply;
      try {
        reply = await requestReply(
          settings,
          key,
          messages,
          controller.signal,
          image,
          { isPrivate: this.isPrivate, inputs }
        );
      } finally {
        this.window.clearTimeout(timeout);
      }
      if (this.abortController !== controller || this.destroyed) {
        return;
      }
      this.appendMessage({ role: "assistant", content: reply });
      this.status(null);
    } catch (error) {
      if (this.abortController === controller && !this.destroyed) {
        this.showError(error);
      }
    } finally {
      if (this.abortController === controller && !this.destroyed) {
        this.abortController = null;
        this.setBusy(false);
        if (!this.element("panel").hidden) {
          input.focus();
        }
      }
    }
  }

  /**
   * Captures the page with its answer controls labelled, asks the model to
   * answer the visible question, and selects the answer on the page without
   * focusing it. A closed chat stays closed; the answer is added to it.
   *
   * @param {Element} [browser] The tab to answer, by default the selected one.
   */
  async snapAndSelect(browser = this.window.gBrowser.selectedBrowser) {
    const windowGlobal = browser.browsingContext?.currentWindowGlobal;
    await this.ready;
    if (this.abortController || this.destroyed) {
      return;
    }
    const controller = new this.window.AbortController();
    this.abortController = controller;
    const active = () => this.abortController === controller && !this.destroyed;
    this.setBusy(true);
    try {
      const settings = NativeChatStore.getSettings();
      const key = await NativeChatStore.getKey(settings.endpoint);
      const history = this.isPrivate
        ? this.messages
        : await NativeChatStore.loadHistory();
      buildRequest(settings, key, [{ role: "user", content: "" }], null);
      if (!active()) {
        return;
      }
      const quick = NativeChatStore.getQuickAnswerSettings();
      this.status("native-chat-capturing");
      if (browser.browsingContext?.currentWindowGlobal !== windowGlobal) {
        throw new Error("native-chat-screenshot-error");
      }
      let labels = { choices: [], width: 0 };
      if (quick.autoSelect) {
        try {
          labels = await windowGlobal
            .getActor(QUIZ_ACTOR)
            .sendQuery("NativeChatQuiz:Choices");
        } catch {}
      }
      let image;
      try {
        image = await capturePage(
          browser,
          this.window,
          quick.autoSelect ? { labels } : {}
        );
      } catch {
        throw new Error("native-chat-screenshot-error");
      }
      const content = await this.document.l10n.formatValue(
        quick.autoSelect
          ? "native-chat-snap-sent"
          : "native-chat-screenshot-sent"
      );
      if (!active()) {
        return;
      }
      this.appendMessage({ role: "user", content, preview: image.preview });
      this.status("native-chat-working");
      const messages = await this.resolveAttachments(
        trimMessages([
          ...history,
          {
            role: "user",
            content: quick.autoSelect
              ? buildSelectPrompt(labels.choices)
              : QUICK_ANSWER_PROMPT,
          },
        ])
      );
      const signal = this.window.AbortSignal.any([
        controller.signal,
        this.window.AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]);
      let reply;
      try {
        reply = await requestReply(settings, key, messages, signal, image, {
          isPrivate: this.isPrivate,
          systemPrompt: quick.autoSelect
            ? SELECT_SYSTEM_PROMPT
            : QUICK_ANSWER_SYSTEM_PROMPT,
        });
      } catch (error) {
        if (signal.reason?.name === "TimeoutError") {
          throw new Error("native-chat-timeout");
        }
        throw error;
      }
      if (!active()) {
        return;
      }
      if (!quick.autoSelect) {
        const answer = reply.trim();
        this.appendMessage({ role: "assistant", content: answer });
        if (quick.showAnswerOverlay && answer) {
          this.showAnswerOverlay(answer, { browser });
        }
        this.status(null);
        return;
      }
      const parsed = parseSelectReply(reply, labels.choices);
      const wanted =
        parsed.select.length ||
        Object.keys(parsed.type).length ||
        Object.keys(parsed.choose).length;
      const onHover = quick.selectOnHover;
      let done = [];
      if (
        wanted &&
        browser.browsingContext?.currentWindowGlobal === windowGlobal
      ) {
        done =
          (await windowGlobal
            .getActor(QUIZ_ACTOR)
            .sendQuery("NativeChatQuiz:Choose", { ...parsed, onHover })
            .catch(() => [])) ?? [];
      }
      if (!active()) {
        return;
      }
      const items = describeSelection(done, labels.choices, parsed);
      const answerText = parsed.answer || reply.trim();
      const lines = [answerText];
      if (items.length) {
        lines.push(
          await this.document.l10n.formatValue(
            onHover ? "native-chat-select-hover-ready" : "native-chat-selected",
            {
              items: items.join("; "),
            }
          )
        );
      }
      this.appendMessage({ role: "assistant", content: lines.join("\n") });
      if (quick.showAnswerOverlay && answerText) {
        this.showAnswerOverlay(answerText, { browser });
      }
      if (wanted && !items.length) {
        this.status("native-chat-select-none", true);
      } else {
        this.status(null);
      }
    } catch (error) {
      if (active()) {
        this.showError(error);
      }
    } finally {
      if (active()) {
        this.abortController = null;
        this.setBusy(false);
      }
    }
  }

  /**
   * Answers the quiz questions on the selected page with the model, fills the
   * answers into the page, and adds a summary of them to the conversation.
   */
  async autofill() {
    const browser = this.window.gBrowser.selectedBrowser;
    const windowGlobal = browser.browsingContext?.currentWindowGlobal;
    await this.ready;
    if (this.abortController || this.destroyed) {
      return;
    }
    const controller = new this.window.AbortController();
    this.abortController = controller;
    const active = () => this.abortController === controller && !this.destroyed;
    this.setBusy(true);
    try {
      await this.open();
      if (!this.element("settings").hidden) {
        await this.toggleSettings();
      }
      const settings = NativeChatStore.getSettings();
      const key = await NativeChatStore.getKey(settings.endpoint);
      buildRequest(settings, key, [{ role: "user", content: "" }], null);
      if (!active()) {
        return;
      }
      this.status("native-chat-autofill-reading");
      if (browser.browsingContext?.currentWindowGlobal !== windowGlobal) {
        throw new Error("native-chat-autofill-none");
      }
      const entries = await collectQuestions(browser);
      if (!active()) {
        return;
      }
      if (!entries.length) {
        throw new Error("native-chat-autofill-none");
      }
      this.appendMessage({
        role: "user",
        content: await this.document.l10n.formatValue(
          "native-chat-autofill-sent"
        ),
      });
      const total = entries.length;
      let done = 0;
      const progress = () =>
        this.status("native-chat-autofill-working", false, { done, total });
      progress();
      let images = null;
      if (entries.some(entry => entry.question.image)) {
        images = await modelAcceptsImages(
          settings,
          key,
          controller.signal
        ).catch(() => null);
        if (!active()) {
          return;
        }
      }
      let stopError = null;
      const request = async (prompt, image) => {
        if (stopError) {
          throw stopError;
        }
        const signal = this.window.AbortSignal.any([
          controller.signal,
          this.window.AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ]);
        try {
          return await requestReply(
            settings,
            key,
            [{ role: "user", content: prompt }],
            signal,
            image,
            {
              isPrivate: this.isPrivate,
              systemPrompt: AUTOFILL_SYSTEM_PROMPT,
              freshSession: true,
              noTools: true,
            }
          );
        } catch (error) {
          if (
            error?.name === "TimeoutError" ||
            signal.reason?.name === "TimeoutError"
          ) {
            throw new Error("native-chat-timeout");
          }
          if (
            STOPPING_STATUSES.has(error?.cause?.status) ||
            error?.message?.endsWith("-auth-error")
          ) {
            stopError ??= error;
          }
          throw error;
        }
      };
      const outcomes = await mapLimited(
        entries,
        QUIZ_CONCURRENCY,
        async entry => {
          let outcome;
          try {
            outcome = await solveQuestion(entry, {
              request,
              window: this.window,
              signal: controller.signal,
              images: images !== false,
            });
          } catch (error) {
            if (!active()) {
              throw error;
            }
            outcome = {
              question: entry.question,
              answers: {},
              unfilled: entry.question.fields.map(field => field.id),
              error,
            };
          }
          done++;
          if (active()) {
            progress();
          }
          return outcome;
        }
      );
      if (!active()) {
        return;
      }
      const failures = outcomes.filter(outcome => outcome.error);
      if (failures.length === outcomes.length) {
        throw failures[0].error;
      }
      this.appendMessage({
        role: "assistant",
        content: await this.describeAutofill(outcomes),
      });
      const incomplete = outcomes.filter(
        outcome => outcome.error || outcome.unfilled.length
      ).length;
      if (incomplete) {
        this.status("native-chat-autofill-partial", true, {
          failed: incomplete,
          total,
        });
      } else {
        this.status("native-chat-autofill-done", false, { total });
      }
    } catch (error) {
      if (active()) {
        this.showError(error);
      }
    } finally {
      if (active()) {
        this.abortController = null;
        this.setBusy(false);
      }
    }
  }

  async describeAutofill(outcomes) {
    const requests = outcomes.map(({ question, answers, unfilled, error }) => {
      const answered = describeAnswers(question, answers);
      if (error || !answered.length) {
        return {
          id: "native-chat-autofill-line-failed",
          args: { number: question.number },
        };
      }
      const answer = answered.map(item => item.text).join("; ");
      if (unfilled.length) {
        return {
          id: "native-chat-autofill-line-partial",
          args: {
            number: question.number,
            answer,
            count: unfilled.length,
            total: question.fields.length,
          },
        };
      }
      return {
        id: "native-chat-autofill-line",
        args: { number: question.number, answer },
      };
    });
    return (await this.document.l10n.formatValues(requests)).join("\n");
  }

  stop() {
    this.abortController?.abort();
    this.abortController = null;
    this.setBusy(false);
    this.status(null);
  }

  clear() {
    this.stop();
    this.hideAnswerOverlay();
    try {
      this.window.gBrowser.selectedBrowser?.browsingContext?.currentWindowGlobal
        ?.getActor(QUIZ_ACTOR)
        .sendAsyncMessage("NativeChatQuiz:CancelPending");
    } catch {}
    this.element("input").value = "";
    this.pending = [];
    this.renderPending();
    this.messages = [];
    resetOpenCodeSessions({ isPrivate: this.isPrivate });
    this.saveHistory();
    this.element("input").focus();
  }

  async reset() {
    await this.ready;
    if (this.destroyed) {
      return;
    }
    this.clear();
    this.status("native-chat-reset-done");
  }

  destroy() {
    this.destroyed = true;
    this.hideAnswerOverlay();
    this.abortController?.abort();
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.chromeObserver.disconnect();
    Services.prefs.removeObserver(APPEARANCE_PREF, this);
    if (!this.isPrivate) {
      Services.obs.removeObserver(this, HISTORY_TOPIC);
    }
  }
}
