/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { FileUtils } from "resource://gre/modules/FileUtils.sys.mjs";
import { NetUtil } from "resource://gre/modules/NetUtil.sys.mjs";

export const MAX_ATTACHMENT_SIZE = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_TEXT = 400000;
export const ATTACHMENT_KINDS = [
  "text",
  "image",
  "pdf",
  "audio",
  "video",
  "file",
];

const MAX_ZIP_ENTRY_SIZE = 50 * 1024 * 1024;
const TEXT_TYPES =
  /^(text\/|application\/(json|xml|javascript|x-sh|x-yaml|yaml|toml|sql|x-tex|x-httpd-php|ld\+json)|image\/svg\+xml)/;
const TEXT_EXTENSIONS =
  /\.(txt|md|markdown|csv|tsv|json|xml|html?|css|js|mjs|ts|tsx|jsx|py|java|c|h|cc|cpp|hpp|cs|go|rs|rb|php|sh|bash|zsh|ps1|bat|sql|yaml|yml|toml|ini|cfg|conf|log|tex|bib|srt|vtt|svg|kt|swift|m|scala|lua|r|pl|dart|vue|svelte)$/i;
const IMAGE_SIGNATURES = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/gif", [0x47, 0x49, 0x46, 0x38]],
];

function startsWith(bytes, signature, offset = 0) {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes, start, end) {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function sniffType(bytes) {
  for (const [type, signature] of IMAGE_SIGNATURES) {
    if (startsWith(bytes, signature)) {
      return type;
    }
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (ascii(bytes, 0, 5) === "%PDF-") {
    return "application/pdf";
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return "application/zip";
  }
  return null;
}

function decodeText(bytes, lenient) {
  if (bytes.subarray(0, 8192).includes(0)) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return lenient ? new TextDecoder("windows-1252").decode(bytes) : null;
  }
}

function limitText(text) {
  if (text.length <= MAX_ATTACHMENT_TEXT) {
    return text;
  }
  return `${text.slice(0, MAX_ATTACHMENT_TEXT)}\n[The rest of the file was cut off.]`;
}

function decodeEntities(text) {
  const named = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
  return text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e) => {
    if (e[0] !== "#") {
      return named[e.toLowerCase()];
    }
    const code =
      e[1].toLowerCase() === "x"
        ? parseInt(e.slice(2), 16)
        : parseInt(e.slice(1), 10);
    try {
      return String.fromCodePoint(code);
    } catch {
      return "";
    }
  });
}

/**
 * Turns document XML into plain text.
 *
 * @param {string} xml
 * @param {Array<[RegExp, string]>} breaks Patterns replaced before tags are
 *   removed, to keep paragraphs, tabs and table cells apart.
 * @returns {string}
 */
function xmlText(xml, breaks) {
  let text = xml;
  for (const [pattern, replacement] of breaks) {
    text = text.replace(pattern, replacement);
  }
  return decodeEntities(text.replace(/<[^>]*>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const WORD_BREAKS = [
  [/<\/w:p>/g, "\n"],
  [/<w:(tab|br|cr)\b[^>]*\/>/g, m => (m.startsWith("<w:tab") ? "\t" : "\n")],
  [/<\/w:tc>/g, "\t"],
];
const SLIDE_BREAKS = [
  [/<\/a:p>/g, "\n"],
  [/<a:br\b[^>]*\/>/g, "\n"],
];
const OPEN_DOCUMENT_BREAKS = [
  [/<\/text:(p|h)>/g, "\n"],
  [/<text:tab\b[^>]*\/>/g, "\t"],
  [/<text:line-break\b[^>]*\/>/g, "\n"],
  [/<\/table:table-cell>/g, "\t"],
  [/<\/table:table-row>/g, "\n"],
];

function readZipEntry(reader, name) {
  if (!reader.hasEntry(name)) {
    return null;
  }
  const entry = reader.getEntry(name);
  if (entry.realSize > MAX_ZIP_ENTRY_SIZE) {
    return null;
  }
  const stream = reader.getInputStream(name);
  try {
    return NetUtil.readInputStreamToString(stream, stream.available(), {
      charset: "UTF-8",
    });
  } finally {
    stream.close();
  }
}

function numberedEntries(reader, pattern) {
  const names = [];
  const entries = reader.findEntries(pattern);
  while (entries.hasMore()) {
    names.push(entries.getNext());
  }
  const number = name => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);
  return names.sort((a, b) => number(a) - number(b));
}

function spreadsheetText(reader) {
  const shared = [
    ...(readZipEntry(reader, "xl/sharedStrings.xml") ?? "").matchAll(
      /<si>([\s\S]*?)<\/si>/g
    ),
  ].map(match => xmlText(match[1], []));
  return numberedEntries(reader, "xl/worksheets/sheet*.xml")
    .map((name, index) => {
      const rows = [
        ...(readZipEntry(reader, name) ?? "").matchAll(
          /<row\b[^>]*>([\s\S]*?)<\/row>/g
        ),
      ].map(row =>
        [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
          .map(([, attributes, body = ""]) => {
            const value = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
            if (/\bt="s"/.test(attributes)) {
              return shared[Number(value)] ?? "";
            }
            if (/\bt="inlineStr"/.test(attributes)) {
              return xmlText(body, []);
            }
            return value === undefined ? "" : decodeEntities(value);
          })
          .join("\t")
      );
      return `Sheet ${index + 1}\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

/**
 * Reads the text of an Office Open XML or OpenDocument file, or returns null
 * for other zip files.
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<string|null>}
 */
async function officeText(bytes) {
  const path = PathUtils.join(
    PathUtils.tempDir,
    `native-chat-${Services.uuid.generateUUID().toString().slice(1, -1)}.zip`
  );
  await IOUtils.write(path, bytes);
  const reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(
    Ci.nsIZipReader
  );
  try {
    reader.open(new FileUtils.File(path));
    if (reader.hasEntry("word/document.xml")) {
      return xmlText(readZipEntry(reader, "word/document.xml"), WORD_BREAKS);
    }
    if (reader.hasEntry("ppt/presentation.xml")) {
      return numberedEntries(reader, "ppt/slides/slide*.xml")
        .map(
          (name, index) =>
            `Slide ${index + 1}\n${xmlText(readZipEntry(reader, name) ?? "", SLIDE_BREAKS)}`
        )
        .join("\n\n");
    }
    if (reader.hasEntry("xl/workbook.xml")) {
      return spreadsheetText(reader);
    }
    if (reader.hasEntry("content.xml") && reader.hasEntry("mimetype")) {
      return xmlText(
        readZipEntry(reader, "content.xml") ?? "",
        OPEN_DOCUMENT_BREAKS
      );
    }
    return null;
  } catch {
    return null;
  } finally {
    reader.close();
    await IOUtils.remove(path).catch(() => {});
  }
}

/**
 * Prepares a file for the chat. Text, source code and office documents become
 * text; images, PDFs, audio and video keep their bytes; anything else is
 * kept as a file that models are told about but cannot read.
 *
 * @param {object} file
 * @param {string} file.name
 * @param {string} [file.type] The MIME type reported by the operating system.
 * @param {Uint8Array} file.bytes
 * @returns {Promise<object>} An attachment with name, mimeType, kind and size,
 *   and either text or bytes.
 */
export async function importAttachment({ name, type = "", bytes }) {
  const size = bytes.byteLength;
  const sniffed = sniffType(bytes);
  const base = { name: name || "file", size };
  if (sniffed?.startsWith("image/")) {
    return { ...base, mimeType: sniffed, kind: "image", bytes };
  }
  if (sniffed === "application/pdf") {
    return { ...base, mimeType: sniffed, kind: "pdf", bytes };
  }
  if (sniffed === "application/zip") {
    const text = await officeText(bytes);
    if (text !== null) {
      return {
        ...base,
        mimeType: type || "application/zip",
        kind: "text",
        text: limitText(text),
      };
    }
  }
  const lenient = TEXT_TYPES.test(type) || TEXT_EXTENSIONS.test(base.name);
  const text = sniffed ? null : decodeText(bytes, lenient);
  if (text !== null) {
    return {
      ...base,
      mimeType: type || "text/plain",
      kind: "text",
      text: limitText(text),
    };
  }
  const mimeType = type || "application/octet-stream";
  const media = mimeType.split("/")[0];
  return {
    ...base,
    mimeType,
    kind: ["audio", "video"].includes(media) ? media : "file",
    bytes,
  };
}

/**
 * Returns the metadata of an attachment that is saved in history.
 *
 * @param {object} attachment
 * @returns {object}
 */
export function attachmentInfo(attachment) {
  const { id, name, mimeType, kind, size } = attachment;
  return { id, name, mimeType, kind, size };
}

function escapeAttribute(value) {
  return String(value).replace(/[&"<>]/g, c => `&#${c.charCodeAt(0)};`);
}

/**
 * Describes an attachment for the model in the message text: the text of a
 * text file, or a note for a file the model cannot read.
 *
 * @param {object} attachment
 * @returns {string}
 */
export function attachmentText(attachment) {
  const name = escapeAttribute(attachment.name);
  if (attachment.kind === "text" && typeof attachment.text === "string") {
    return `<file name="${name}">\n${attachment.text}\n</file>`;
  }
  const type = escapeAttribute(attachment.mimeType);
  if (attachment.missing) {
    return `<file name="${name}" type="${type}">This file is no longer available.</file>`;
  }
  return `<file name="${name}" type="${type}">The user attached this file, but it cannot be sent to this model.</file>`;
}

/**
 * Splits the attachments of a message into the ones sent as files and the
 * text added to the message for the others.
 *
 * @param {object} message
 * @param {string[]} inputs The attachment kinds the model reads as files.
 * @returns {{text: string, files: object[]}}
 */
export function splitAttachments(message, inputs) {
  const files = [];
  const notes = [];
  for (const attachment of message.attachments ?? []) {
    if (
      !attachment.missing &&
      attachment.base64 &&
      inputs.includes(attachment.kind)
    ) {
      files.push(attachment);
    } else {
      notes.push(attachmentText(attachment));
    }
  }
  const text = [message.content, ...notes]
    .filter(part => part?.trim())
    .join("\n\n");
  return { text, files };
}

export function dataUrl(attachment) {
  return `data:${attachment.mimeType};base64,${attachment.base64}`;
}
