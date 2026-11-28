Open the **Grok Bot** tab in any BB thread to chat with one of your Bots, side by side with the thread. Two panels attached to the same Bot share its Grok conversation; the plugin never picks or registers a model for the BB thread.

**What the panel does**

- Live transcript with the Bot's reported activity, search across the latest 200 entries, and per-message threads.
- Rich Bot output: markdown headings, lists, quotes, links, fenced code, and tables. CSV and TSV runs render as real tables in both the bubble and the opened message.
- Inline previews for attachments: images, video, audio, PDF (rendered with pdf.js), Word and PowerPoint (rendered through a local LibreOffice), Excel, CSV, TSV and markdown. A type with no preview offers Open instead of an empty modal.
- Every slow step shows a spinner: first load, link and Bot lookups, file previews and document conversion. Images shimmer until decoded.
- Choice widgets you answer lock and keep the pick highlighted, survive a plugin reinstall, and recover choices that were answered inside Grok's own client when Grok confirms the option afterwards.
- Approval cards for auto-review and local tool permissions, with an explicit Confirm step.
- Reactions on messages, and X post/profile cards with quoted posts and metrics.

**Files stay in both stores**

BB keeps files as project attachments in the thread's environment; the Bot keeps its own uploads in its library. Every crossing copies bytes: sending a BB attachment uploads a copy to the Bot, and sending a Bot file to BB downloads and stores a new project copy named after the original. Neither side ever points at the other's storage, and the plugin records each copy with its direction and both locations.

**Sending both ways**

Use a BB message's action to stage it as a Grok draft, or a Bot reply's bolt to bring text into the BB draft. The attachment viewer's **Send to BB thread** uploads the file into the BB project and submits it as a real message with `composer.submit()`.

**Requirements**

Grok Bot Desktop must be open and signed in on the selected Mac. The host plugin reuses that session to read and send, without running the gbot CLI, and never shows or stores its token. Reply instructions target the authorized BB CLI on that Mac, not the Grok cloud VM.
