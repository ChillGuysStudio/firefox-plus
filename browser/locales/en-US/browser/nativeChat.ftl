# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

native-chat-title = Chat
native-chat-launcher =
    .title = Chat (Alt+C). Drag to move.
    .aria-label = Open chat
native-chat-new =
    .title = New conversation (Alt+R)
    .aria-label = New conversation
native-chat-settings-toggle =
    .title = Settings
    .aria-label = Settings
native-chat-close =
    .title = Close chat (Escape)
    .aria-label = Close chat
native-chat-private = This conversation stays in this private window and is cleared when it closes.
native-chat-provider = Provider
native-chat-custom = OpenAI-compatible server
native-chat-opencode = OpenCode
native-chat-opencode-v2 = OpenCode v2
native-chat-endpoint = API base URL
native-chat-opencode-endpoint = OpenCode server URL
native-chat-opencode-v2-endpoint = OpenCode server URL or pair link
native-chat-model = Model
native-chat-key = API key
native-chat-opencode-key = Server password (optional)
native-chat-opencode-v2-key = Server password or pairing token (optional)
native-chat-server-default-model = Server default
native-chat-settings-info = Keys are saved in the { -brand-short-name } password manager. Messages go directly to this provider when you send them. Page content is never included automatically.
native-chat-messages =
    .aria-label = Conversation
native-chat-empty-title = Ask a question
native-chat-empty = Send a message or capture the question on your screen. Choose your provider in Settings to get started.
native-chat-setup = Open settings
native-chat-input =
    .placeholder = Ask anything…
    .aria-label = Message
native-chat-send =
    .title = Send message
    .aria-label = Send message
native-chat-stop =
    .title = Stop response
    .aria-label = Stop response
native-chat-you = You
native-chat-assistant = Assistant
native-chat-working = Waiting for a reply…
native-chat-settings-saved = Settings saved.
native-chat-invalid-endpoint = Enter an HTTPS API base URL, or HTTP for a localhost server, without credentials, a query, or a fragment.
native-chat-missing-model = Choose a provider and enter its model ID in Settings.
native-chat-missing-key = Add your provider’s API key in Settings.
native-chat-empty-response = The provider returned no text. Check the model ID or try again.
# $status (number) is the HTTP response status code.
native-chat-request-error = The provider returned HTTP { $status }. Check your settings and try again.
# $message (string) is the error message sent by the provider, usually in English.
native-chat-provider-error = The provider returned an error: { $message }
native-chat-network-error = Could not reach the provider. Check the API base URL and your connection, then try again.
native-chat-timeout = The provider did not reply within two minutes. Try again or choose another model.
native-chat-storage-error = Could not save chat data. Check that your profile and password manager are available.
native-chat-opencode-auth-error = OpenCode authentication failed. Check the server password in Settings.
native-chat-opencode-v2-auth-error = OpenCode v2 authentication failed. Check your password or paste a fresh pair link.
native-chat-opencode-v2-pair-error = OpenCode v2 pairing link is invalid or expired. Run opencode pair again and paste the new link.

native-chat-appearance = Appearance
native-chat-connection = AI provider
native-chat-chat-opacity = Chat opacity
native-chat-button-opacity = Button opacity
native-chat-hide-button = Hide floating button (open with Alt+C)
native-chat-reset-position = Reset button position
native-chat-reset-hint = Lost the button? Alt+Shift+R restores it to the bottom-right corner and makes it visible.
native-chat-quick-answer = Quick answer (Alt+Shift+Q)
native-chat-quad-click = Trigger on 4 taps/clicks within 2 s
native-chat-auto-select = Auto-select answer on page
native-chat-select-on-hover = On hover (0.5 s delay)
native-chat-show-answer-overlay = Show answer on screen
native-chat-answer-opacity = Answer opacity
native-chat-answer-color = Answer color
native-chat-answer-color-reset = Reset
native-chat-answer-overlay-hint = Shows the answer in the bottom-left corner. Drag to move; click anywhere once to hide.
native-chat-answer-banner =
    .title = Drag to move. Click to hide.
native-chat-answer-preview = Answer preview
native-chat-position-reset = Button restored to the bottom-right corner.
native-chat-not-configured = Choose a provider to begin
native-chat-composer-hint = Enter to send · Shift+Enter for a new line
native-chat-screenshot =
    .title = Screenshot and answer (Alt+Q)
    .aria-label = Take a screenshot and answer the visible question
native-chat-capturing = Capturing the visible page…
native-chat-screenshot-sent = Screenshot · answer the visible question
native-chat-snap-sent = Screenshot · answer and select it on the page
# $items (string) is a list of the answers that were selected or entered.
native-chat-selected = Selected on the page: { $items }
# $items (string) is a list of the answers queued to be selected or entered on hover.
native-chat-select-hover-ready = Ready to select on hover: { $items }
native-chat-select-none = The answer could not be selected on the page. Select it yourself.
native-chat-preview =
    .title = Show the screenshot larger or smaller
    .aria-label = Screenshot
native-chat-screenshot-error = Could not capture this page. Wait for it to finish loading, then try again.
native-chat-autofill =
    .title = Answer and fill in the quiz on this page (Alt+A)
    .aria-label = Answer and fill in the quiz questions on this page
native-chat-attach =
    .title = Attach files
    .aria-label = Attach files
native-chat-attach-title = Attach files
native-chat-attachments =
    .aria-label = Attached files
# $name (string) is the name of an attached file.
native-chat-remove-attachment =
    .title = Remove { $name }
    .aria-label = Remove { $name }
# $name (string) is the name of the file.
native-chat-attachment-too-large = { $name } is larger than 20 MB and was not attached.
# $name (string) is the name of the file.
native-chat-attachment-error = Could not read { $name }.
native-chat-reset-done = Started a new conversation. Attached files were removed.
native-chat-autofill-sent = Autofill · answer the quiz questions on this page
native-chat-autofill-reading = Reading the questions on this page…
# $done (number) is how many questions have been answered so far.
# $total (number) is how many questions were found on the page.
native-chat-autofill-working = Answering questions… { $done } of { $total } done
# $total (number) is how many questions were filled in.
native-chat-autofill-done =
    { $total ->
        [one] Filled in 1 question. Check the answer before you submit.
       *[other] Filled in { $total } questions. Check the answers before you submit.
    }
# $failed (number) is how many questions were not filled in completely.
# $total (number) is how many questions were found on the page.
native-chat-autofill-partial = { $failed } of { $total } questions could not be filled in completely. The reply lists what was entered.
native-chat-autofill-none = No quiz questions to fill in were found on this page. Open a quiz attempt, then try again.
# $number (string) is the question number shown on the page.
# $answer (string) is the answer that was filled in.
native-chat-autofill-line = Question { $number }: { $answer }
# $number (string) is the question number shown on the page.
# $answer (string) is the answer that was filled in.
# $count (number) is how many answer fields of the question were not filled in.
# $total (number) is how many answer fields the question has.
native-chat-autofill-line-partial = Question { $number }: { $answer } ({ $count } of { $total } answer fields not filled in)
# $number (string) is the question number shown on the page.
native-chat-autofill-line-failed = Question { $number }: no answer could be filled in.
