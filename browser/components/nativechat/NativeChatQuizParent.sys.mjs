/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent side of the quiz actor. The chat sends it queries; it has no state.
 * It starts a screenshot answer when a page is clicked four times in a row.
 */
export class NativeChatQuizParent extends JSWindowActorParent {
  receiveMessage(message) {
    if (message.name !== "NativeChatQuiz:QuadClick") {
      return;
    }
    const browser = this.browsingContext.top.embedderElement;
    const win = this.browsingContext.topChromeWindow;
    if (browser && win?.gBrowser?.selectedBrowser === browser) {
      win.gNativeChat?.snapAndSelect(browser);
    }
  }
}
