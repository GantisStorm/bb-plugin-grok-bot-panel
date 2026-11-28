# Grok Bot Panel

Open the **Grok Bot** tab in a BB thread and attach an individual Bot. Switching or detaching does not change the BB provider, delete the Bot, or change anything in the Grok account. The plugin does not register a model.

X post and profile cards come directly from the Grok conversation, without a second X API request. Tweet photos and avatars load from the public X image CDN. If Grok supplies only a text link, it stays a link; private attachments aren't fetched or proxied.

The visible chat refreshes continuously while Grok reports activity or a reply is pending — up to three overlapping probes spaced a third of the measured round-trip — and every five seconds otherwise; it pauses when hidden or closed. Polls skip the app-running subprocess check; send and attach still perform it. Display rows are built on the Mac, so raw transcript entries with unused metadata are not sent to the BB server. A sent message appears immediately.

Use the magnifier to search the latest 200 transcript entries. The plugin bundles the gateway client, desktop session decryption, backend send path and text decoder adapted from the local `grok-bot-cli` 0.12.5 source under its [MIT license](third-party/grok-bot-cli/LICENSE). It does not import or execute the CLI.

Under **Settings → Plugins → Grok Bot Panel**, **Send permission** controls confirmation for panel and BB-agent sends across linked threads. **Ask before sending** (default) shows the destination and exact outgoing text. **Always send** skips send approval. Reply routing is a separate choice; cancelling preserves a panel draft. **Deliver returned replies as** chooses **Queue** (append after the current turn) or **Interrupt** (steer the running turn, retrying once with `--mode auto` when BB reports no live turn).

Saying “ask Grok”, “tell Grok”, or “use Grok” routes through this plugin. If the thread has no Bot attached, the agent calls `grok_attach_bot` first — the named Bot, or the only one — then continues the request. With several Bots and no name given, it reports the names instead of guessing. Sends still follow **Send permission**.

The mark in `assets/` is the Grok logo, used to identify the app this panel talks to. Vendored CLI code keeps its MIT license in `third-party/grok-bot-cli/LICENSE`; screenshots in `screenshots/` use fixtures only. The plugin is not affiliated with or endorsed by xAI.

## Replies and message threads

- **Return matching replies to this BB thread**: **Ask each time** (default), **Always return**, or **Never return**. When enabled, each send includes the originating thread, a unique reference and the command `/opt/homebrew/bin/bb thread tell … --mode queue --message-file -`. Grok is instructed to run it on the connected Mac running BB, using Desktop’s local execution and its normal approvals. If unavailable, Grok should report the issue rather than try the cloud VM. The plugin does not grant access or verify that Grok posted the reply.
- Use **Open message thread** beside a message for a rooted read. Recent search still covers at most 200 entries, not the full archive.

## Screenshots

Live panel rendering of the message types, attachments and widgets.

| | |
|---|---|
| ![Conversation, markdown and attachments](screenshots/demo-messages.png) | ![Widgets, approval and X cards](screenshots/demo-widgets.png) |
| ![Inline PDF preview](screenshots/demo-pdf.png) | ![PowerPoint slides rendered as pages](screenshots/demo-deck.png) |
| ![CSV rendered as a table](screenshots/demo-csv.png) | ![Answered widget with the pick locked](screenshots/demo-widget-answered.png) |

![Composer](screenshots/demo-composer.png)

## Setup

Select the enrolled machine under **Grok Bot Panel → Grok Bot machine ID**. No token or gateway URL is configured in BB. The host plugin reuses the signed-in Grok Bot Desktop session on that Mac exactly as the patched `gbot` did: it reads the app's saved gateway descriptor or account token, asks the app's backend for a gateway route, and sends through the app's own backend. The token is decrypted in memory on that Mac and is never sent to the BB server, stored by the plugin, or logged.

Leave **Grok Bot open and signed in** on that machine. Before a roster read, transcript read or send, the host checks the running app by its macOS bundle ID. If closed, open it and choose **Retry** in the panel; nothing is launched automatically. Reattach after switching the app's active account.

```sh
npm ci
bb plugin build
bb plugin install .
bb machine list
bb plugin config grok-bot-panel set hostId <machine-id>
```

The server stores the host and Bot identity per thread, not message bodies. No relays, provider replacement, approval handling, credential exports, or X connector configuration. A Bot may act on commands: review the intended recipient and text before sending. A delivery receipt is not a reply; if delivery is uncertain, check the transcript instead of resending.

This reuses an interface Grok Bot Desktop does not document or support, so a Desktop update can break reads or sends until the port is updated. A refused send is reported, never retried. If the app is signed out or the selected account changed, reattach the Bot.

Videos, audio and files the Bot attaches cannot be played here — they stay in Grok Bot's sandbox — so each renders as a named card. Clicking it opens a modal by file type: Markdown renders, DOCX renders headings, bold/italic and lists, XLSX renders sheet values as tables, PPTX renders per-slide text and bullets, other text opens as monospace, PDF opens in an iframe the same way BB's built-in PDF preview does (iframes use the app's own viewer), and unknown types show the file card; nothing is downloaded.

## Attachments

Attach images, video, audio or documents with the `+` button in the composer, or drop them on BB's own thread composer — panel sends forward both; each file uploads to the Bot's own store (single PUT, or presigned multipart above 4 MB, 50 MB cap) and the message carries the returned sandbox path. Files the Bot sends back render in place — images and video through a short-lived signed URL refreshed on each transcript poll, other files as a card that opens Grok Bot.

Reactions the Bot or you already left render under a message, and the roster marks unread and running Bots. Bot text renders Markdown — headings, bold, code, lists, task lists, tables, quotes and links — and choice widgets answer through the app. Sending a message also asks the app's acceptance endpoint, so a refused prompt never reports as accepted.

## Platforms

The plugin runs wherever BB's host daemon can run: **macOS and Windows** are the supported targets, because that is where Grok Bot Desktop signs in and stores its session. Linux is untested. Platform differences live in the host: the app-running check uses Launch Services on macOS, `tasklist` on Windows and `pgrep` on Linux, and the reply instruction uses whichever `bb` resolves on that machine (`BB_CLI` overrides it).

## Checks

Use `npm exec tsc -- --noEmit`, `bb plugin build`, then `npm test` (`node --experimental-strip-types --test test/*.test.mjs`) with a Node version matching the installed `better-sqlite3` native module. Tests use synthetic Bot identities, a temporary HOME and stubbed fetch; they never contact Grok or read the real Keychain.
