/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { JSONFile } from "resource://gre/modules/JSONFile.sys.mjs";
import {
  ATTACHMENT_KINDS,
  attachmentInfo,
} from "moz-src:///browser/components/nativechat/NativeChatAttachments.sys.mjs";
import {
  isOpenCodeProvider,
  normalizeEndpoint,
  pairOpenCodeV2,
  parseOpenCodePairLink,
  PROVIDERS,
} from "moz-src:///browser/components/nativechat/NativeChatProvider.sys.mjs";

const PREF = "browser.nativeChat.";
const ORIGIN = "chrome://firefox-plus-native-chat";
const LoginInfo = Components.Constructor(
  "@mozilla.org/login-manager/loginInfo;1",
  "nsILoginInfo",
  "init"
);
export const HISTORY_TOPIC = "firefox-plus-native-chat-history-changed";
export const MAX_MESSAGES = 100;
export const DEFAULT_APPEARANCE = { chatOpacity: 95, buttonOpacity: 60 };
export const APPEARANCE_PREF = PREF;
const ATTACHMENT_ID = /^[0-9a-f-]{36}$/;
const PREVIEW = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const MAX_PREVIEW_LENGTH = 400000;
let historyFile;
let historyReady;

function attachmentDir() {
  return PathUtils.join(PathUtils.profileDir, "native-chat-attachments");
}

function attachmentIds(messages) {
  return new Set(
    messages.flatMap(message => message.attachments ?? []).map(({ id }) => id)
  );
}

function cleanMessage(message) {
  if (
    !["user", "assistant"].includes(message?.role) ||
    typeof message.content !== "string"
  ) {
    return null;
  }
  const attachments = Array.isArray(message.attachments)
    ? message.attachments
        .filter(
          item =>
            ATTACHMENT_ID.test(item?.id) &&
            typeof item.name === "string" &&
            typeof item.mimeType === "string" &&
            ATTACHMENT_KINDS.includes(item.kind)
        )
        .map(attachmentInfo)
    : [];
  const clean = { role: message.role, content: message.content };
  if (attachments.length) {
    clean.attachments = attachments;
  }
  if (
    typeof message.preview === "string" &&
    message.preview.length <= MAX_PREVIEW_LENGTH &&
    PREVIEW.test(message.preview)
  ) {
    clean.preview = message.preview;
  }
  return clean;
}

/**
 * Keeps the newest MAX_MESSAGES messages. Older messages without attachments
 * are dropped first, so files stay in the conversation until it is cleared.
 *
 * @param {object[]} messages
 * @returns {object[]}
 */
export function trimMessages(messages) {
  let excess = messages.length - MAX_MESSAGES;
  if (excess <= 0) {
    return messages;
  }
  const kept = messages.filter((message, index) => {
    if (
      excess > 0 &&
      !message.attachments?.length &&
      index < messages.length - 1
    ) {
      excess--;
      return false;
    }
    return true;
  });
  return kept.slice(-MAX_MESSAGES);
}

async function removeAttachments(ids) {
  for (const id of ids) {
    await IOUtils.remove(PathUtils.join(attachmentDir(), id)).catch(() => {});
  }
}

async function removeUnusedAttachments(messages) {
  const used = attachmentIds(messages);
  const children = await IOUtils.getChildren(attachmentDir()).catch(() => []);
  await removeAttachments(
    children.map(path => PathUtils.filename(path)).filter(id => !used.has(id))
  );
}

function copyMessage(message) {
  return message.attachments
    ? {
        ...message,
        attachments: message.attachments.map(item => ({ ...item })),
      }
    : { ...message };
}

export const NativeChatStore = {
  getAppearance() {
    return Object.fromEntries(
      Object.entries(DEFAULT_APPEARANCE).map(([name, value]) => [
        name,
        Math.min(
          100,
          Math.max(5, Services.prefs.getIntPref(`${PREF}${name}`, value))
        ),
      ])
    );
  },

  saveAppearance(appearance) {
    for (const name of Object.keys(DEFAULT_APPEARANCE)) {
      const value = appearance[name];
      if (Number.isFinite(value)) {
        Services.prefs.setIntPref(
          `${PREF}${name}`,
          Math.min(100, Math.max(5, Math.round(value)))
        );
      }
    }
  },

  getSettings() {
    const provider = Services.prefs.getStringPref(`${PREF}provider`, "openai");
    return {
      provider: Object.hasOwn(PROVIDERS, provider) ? provider : "openai",
      endpoint: Services.prefs.getStringPref(
        `${PREF}endpoint`,
        PROVIDERS.openai
      ),
      model: Services.prefs.getStringPref(`${PREF}model`, ""),
    };
  },

  async saveSettings(settings, apiKey) {
    let effectiveEndpoint = settings.endpoint;
    let effectiveKey = apiKey;

    if (settings.provider === "opencode-v2") {
      const endpointPair = parseOpenCodePairLink(effectiveEndpoint);
      const keyPair = parseOpenCodePairLink(effectiveKey);
      let pairCandidate = null;
      if (endpointPair) {
        pairCandidate = effectiveEndpoint;
      } else if (keyPair) {
        pairCandidate = effectiveKey;
      }
      if (pairCandidate) {
        const paired = await pairOpenCodeV2(pairCandidate);
        effectiveEndpoint = paired.baseUrl;
        effectiveKey = paired.password;
      }
    }

    const endpoint = normalizeEndpoint(effectiveEndpoint);
    const isOpenCode = isOpenCodeProvider(settings.provider);
    if (
      !Object.hasOwn(PROVIDERS, settings.provider) ||
      (!settings.model.trim() && !isOpenCode)
    ) {
      throw new Error("native-chat-missing-model");
    }

    const logins = await Services.logins.searchLoginsAsync({
      origin: ORIGIN,
      httpRealm: endpoint,
    });
    if (effectiveKey) {
      const login = new LoginInfo(
        ORIGIN,
        null,
        endpoint,
        "api-key",
        effectiveKey,
        "",
        ""
      );
      if (logins.length) {
        await Services.logins.modifyLoginAsync(logins[0], login);
      } else {
        await Services.logins.addLoginAsync(login);
      }
    } else {
      for (const login of logins) {
        await Services.logins.removeLoginAsync(login);
      }
    }

    Services.prefs.setStringPref(`${PREF}provider`, settings.provider);
    Services.prefs.setStringPref(`${PREF}endpoint`, endpoint);
    Services.prefs.setStringPref(`${PREF}model`, settings.model.trim());
    return { endpoint, key: effectiveKey };
  },

  async getKey(endpoint) {
    return (
      (
        await Services.logins.searchLoginsAsync({
          origin: ORIGIN,
          httpRealm: normalizeEndpoint(endpoint),
        })
      )[0]?.password || ""
    );
  },

  async loadHistory() {
    if (!historyReady) {
      historyFile = new JSONFile({
        path: PathUtils.join(PathUtils.profileDir, "native-chat-history.json"),
        dataPostProcessor(data) {
          return {
            messages: Array.isArray(data?.messages)
              ? trimMessages(data.messages.map(cleanMessage).filter(Boolean))
              : [],
          };
        },
      });
      historyReady = historyFile
        .load()
        .then(() => removeUnusedAttachments(historyFile.data.messages));
    }
    await historyReady;
    return historyFile.data.messages.map(copyMessage);
  },

  saveHistory(messages) {
    const previous = attachmentIds(historyFile.data.messages);
    historyFile.data = {
      messages: trimMessages(messages.map(cleanMessage).filter(Boolean)),
    };
    historyFile.saveSoon();
    if (!historyFile.data.messages.length) {
      IOUtils.remove(attachmentDir(), { recursive: true }).catch(() => {});
    } else {
      const current = attachmentIds(historyFile.data.messages);
      removeAttachments([...previous].filter(id => !current.has(id)));
    }
    Services.obs.notifyObservers(
      null,
      HISTORY_TOPIC,
      messages.length ? null : "reset"
    );
  },

  appendMessage(message) {
    this.saveHistory([...historyFile.data.messages, message]);
    return historyFile.data.messages.map(copyMessage);
  },

  /**
   * Saves the contents of an attachment in the profile and returns its
   * metadata for the history.
   *
   * @param {object} attachment From importAttachment.
   * @returns {Promise<object>}
   */
  async saveAttachment(attachment) {
    const id = Services.uuid.generateUUID().toString().slice(1, -1);
    await IOUtils.makeDirectory(attachmentDir(), { permissions: 0o700 });
    const path = PathUtils.join(attachmentDir(), id);
    if (attachment.kind === "text") {
      await IOUtils.writeUTF8(path, attachment.text);
    } else {
      await IOUtils.write(path, attachment.bytes);
    }
    return attachmentInfo({ ...attachment, id });
  },

  /**
   * Reads the contents of a saved attachment.
   *
   * @param {object} attachment Metadata from the history.
   * @returns {Promise<object>} The attachment with text or bytes.
   */
  async readAttachment(attachment) {
    if (!ATTACHMENT_ID.test(attachment.id)) {
      throw new Error("Invalid attachment");
    }
    const path = PathUtils.join(attachmentDir(), attachment.id);
    if (attachment.kind === "text") {
      return { ...attachment, text: await IOUtils.readUTF8(path) };
    }
    return { ...attachment, bytes: await IOUtils.read(path) };
  },

  getPosition() {
    try {
      const position = JSON.parse(
        Services.prefs.getStringPref(`${PREF}position`, "null")
      );
      if (Number.isFinite(position?.x) && Number.isFinite(position?.y)) {
        return position;
      }
    } catch {}
    return { x: 1, y: 1 };
  },

  savePosition(position) {
    Services.prefs.setStringPref(`${PREF}position`, JSON.stringify(position));
  },
};
