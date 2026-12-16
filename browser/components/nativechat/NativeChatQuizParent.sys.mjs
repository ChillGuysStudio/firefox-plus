/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { NativeChatStore } from "moz-src:///browser/components/nativechat/NativeChatStore.sys.mjs";

/**
 * Parent side of the quiz actor. The chat sends it queries; it has no state.
 * It forwards 4-click triggers and click-to-dismiss events for the active tab.
 */
export class NativeChatQuizParent extends JSWindowActorParent {
  receiveMessage(message) {
    const browser = this.browsingContext.top.embedderElement;
    const win = this.browsingContext.topChromeWindow;
    if (!browser || win?.gBrowser?.selectedBrowser !== browser) {
      return;
    }
    if (message.name === "NativeChatQuiz:DismissAnswer") {
      win.gNativeChat?.hideAnswerOverlay();
      return;
    }
    if (
      message.name === "NativeChatQuiz:QuadClick" &&
      NativeChatStore.getQuickAnswerSettings().quadClick
    ) {
      win.gNativeChat?.snapAndSelect(browser);
    }
  }
}
