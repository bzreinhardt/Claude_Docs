# Claude Google Docs Editor

A Chrome and Brave extension for editing, reviewing, and discussing Google Docs with Claude, GPT, Gemini, and other models. Use subscriptions through a local macOS companion or pay for requests through OpenRouter.

## Features

- **Document Analysis**: Analyzes Google Docs content for grammar, clarity, conciseness, and tone
- **Human-Like Reviews**: Get a whole-document review from a chosen reviewer persona (balanced editor, tough editor, supportive peer, target reader, or subject-matter expert) — an overall assessment in the sidebar plus margin comments anchored to passages in the doc
- **Model Selection**: The sidebar and Settings automatically pick up new models from OpenRouter. Choose a specific version or follow a family with **Latest**.
- **Native Suggested Edits**: AI edits appear as real Google Docs suggestions (strikethrough + suggested text), exactly like a human collaborator in Suggesting mode — accept or reject them in the doc or from the sidebar. Requires the [Docs API Developer Preview](https://developers.google.com/workspace/preview); falls back to inline highlighting plus explanatory comments otherwise (the sidebar tells you which mode was used).
- **Comments**: Explains each suggested edit as a reply inside the suggestion's own thread (same margin card as the change, via the preview `AddCommentReplyRequest` with `suggestionId`); falls back to a comment anchored to the passage, then to Drive API quoted comments
- **Clear AI Attribution**: Suggestions and comments are authored by your Google account (that's how OAuth works), so every comment is prefixed with the AI that wrote it (e.g. "🤖 Claude (AI)") to make its origin unmistakable to collaborators
- **High-Level Feedback**: Alongside concrete edits, the edit pass posts an overall assessment as a comment at the top of the doc, plus passage-anchored feedback comments (structure, argument, flow) that don't propose a specific text change
- **TK suggestions** — Find {tk} markers, compare possible fills with source passages and optionally watch for new gaps in the active tab.
- **Writing modes** — Coach offers alternatives and step-by-step sketches, Critic focuses on feedback, and Editor enables changes to the draft.
- **Chat** — Ask questions, refine a rewrite in conversation and apply the version you choose as a suggested edit.
- **Attachments**: Give the model instructions, examples or other material from files and Google Docs. Each Doc has its own set.
- **Selection Support**: Select text and ask about specific passages, always with the whole document as context
- **Comment Threads**: Ask the AI to answer a reply in a margin thread you or the AI started
- **Iterative review** — Track criticism across drafts, check the changed passages and reopen decisions. The report stays in the sidebar.
- **Comprehension test** — Get a first impression from a reader who sees only the current tab’s text. Compare the reading with what you meant to communicate in a separate step.
- **Multi-model review** — Compare two or three independent reviews in the sidebar. Expand each reviewer’s feedback to check the synthesis.
- **Multi-Tab Support**: Works with Google Docs' tab feature (multiple tabs within a single document)

## Architecture

```
google-docs-claude-editor/
├── manifest.json              # Chrome extension manifest (MV3)
├── background/
│   └── service-worker.js      # Background service worker - orchestrates APIs
├── content/
│   └── content.js             # Content script - runs on Google Docs pages
├── sidebar/
│   ├── sidebar.html           # Main UI panel
│   ├── sidebar.js             # Sidebar controller
│   ├── attachments.js         # Per-Doc file picker, notes and previews
│   └── sidebar.css            # Styles
├── popup/
│   ├── popup.html/js/css      # Extension popup (minimal)
├── options/
│   ├── options.html/js/css    # Billing, model and writing preferences
├── lib/
│   ├── google-api.js          # Google Docs/Drive API wrapper
│   ├── claude-api.js          # Editing prompts and OpenRouter requests
│   ├── billing.js             # Subscription routing and paid retry checks
│   ├── attachments.js         # Text import, local storage and model context
│   ├── model-catalog.js       # Fetch and filter OpenRouter chat models
│   ├── model-picker.js        # Shared sidebar and Settings menu
│   ├── document-parser.js     # Parses Google Docs JSON to text
│   └── chat-manager.js        # Manages conversation history
└── icons/
    └── icon16/48/128.png      # Extension icons
```

## Setup Instructions

### Prerequisites

1. **Google Cloud Project** with:
   - Google Docs API enabled
   - Google Drive API enabled
   - OAuth 2.0 credentials (Chrome Extension type)

2. **Access to a model** through a signed-in subscription client on macOS or an [OpenRouter API key](https://openrouter.ai/settings/keys).

### Step 1: Google Cloud Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select an existing one
3. Enable the following APIs:
   - Google Docs API
   - Google Drive API
4. Go to **APIs & Services > Credentials**
5. Click **Create Credentials > OAuth client ID**
6. Select **Chrome Extension** as the application type
7. You'll need the extension ID (get this after loading the extension in step 2, then come back)
8. Copy the **Client ID** - you'll need it for the manifest

### Step 2: Configure the Extension

1. Open `google-docs-claude-editor/manifest.json`
2. Update the `oauth2.client_id` with your Google OAuth Client ID:
   ```json
   "oauth2": {
     "client_id": "YOUR_CLIENT_ID.apps.googleusercontent.com",
     "scopes": [
       "https://www.googleapis.com/auth/documents",
       "https://www.googleapis.com/auth/drive.file"
     ]
   }
   ```

### Step 3: Load the Extension in Chrome

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in top right)
3. Click **Load unpacked**
4. Select the `google-docs-claude-editor` folder
5. Note the **Extension ID** shown under the extension name
6. Go back to Google Cloud Console and add this ID to your OAuth credentials

### Step 4: Choose how to pay for model requests

**Subscription only** is the default, including when upgrading with a saved OpenRouter key. The companion runs on macOS with Python 3 and Apple's Command Line Tools. The installer compiles a small PDFKit text reader with `swiftc`. Install and sign in to the official clients you want to use.

| Model | Client | Sign-in |
| --- | --- | --- |
| GPT | Codex (`codex`) | ChatGPT |
| Claude | Claude Code (`claude`) | Claude subscription |
| Gemini | Antigravity (`agy`) | Google account |

The companion finds clients in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` or `/bin`. Run the following from the repository root with your unpacked extension ID. For Chrome, replace `brave` with `chrome`.

```sh
/usr/bin/python3 -B companion/install.py YOUR_EXTENSION_ID --browser brave
```

Reload the extension and click **Settings → Check connections**. The check reports sign-ins and available Gemini models without reading a Doc. Re-run the installer after updating the companion. It copies the host to `~/Library/Application Support/Docs Editor/<extension ID>` and registers it for that ID only. [Brave on macOS](https://github.com/brave/brave-core/blob/master/app/brave_main_delegate.cc) and Chrome both read registrations from `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`. The browser starts a process per request. No server listens on a port.

Use **Billing** in the sidebar for an immediate change on this machine. In Settings, click **Save Settings**. The model and any configured OpenRouter key use browser sync storage. The billing choice and seat confirmation stay local.

- **Subscription only** stops on a reported limit, missing login or unavailable model. No document request goes to OpenRouter.
- **Subscription preferred** asks before sending one request and its document context to OpenRouter after a reported limit. Canceling or waiting 25 seconds stops the request. Background style learning never triggers a paid retry.
- **OpenRouter (paid)** sends every model request to OpenRouter, including style learning. The companion is optional in this mode unless you want to attach PDF or Word files. Both paid options require a key in Settings to use OpenRouter.

**Provider charges** can still apply if the provider allows automatic extra usage. Disable paid overages in ChatGPT and Claude if you want a hard spending limit. The companion disables Google AI credit overages for its Gemini requests. For [Claude Fable on Team](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan), confirm a Premium seat in Settings before using Fable. A Standard seat uses paid credits from the first request. Leave the box unchecked and use Opus or Sonnet if unsure. Clear it if your seat changes.

**Privacy** — The companion sends the editing brief and conversation (which can include document text, comments and writing samples) to the selected client over standard input. The client contacts its provider using its own sign-in. Its history and data retention settings apply. The extension never needs your subscription tokens.

### Step 5: Authorize Google Access

1. Open any Google Doc
2. Open the extension sidebar (click the extension icon)
3. Click **Get Suggestions** or **Authorize**
4. Complete the Google OAuth flow to grant document access

## Usage

### Attaching files and Google Docs

Click the paperclip beside the document title or drop files into the sidebar. Add a note to any file if you want to explain how to use it. Click **Preview** to check the extracted text, then **Save**. The paperclip shows how many files are enabled. Reopen it to uncheck, refresh or remove files and save your changes.

For example, attach the application guidelines and a successful proposal. Ask “Which requirements does this draft miss? Compare its level of detail to the example.” The model infers the purpose of each attachment from the request, the material and any notes.

- **Files** — UTF-8 text and Markdown open directly. PDF, DOCX and DOC use the updated Mac companion in step 4. Files can be up to 5 MB each. Checked files can total up to 100,000 characters. Uncheck files or use excerpts for smaller model context windows.
- **Google Docs** — Paste a link and click **Add Doc**. The Google account connected to the extension must be able to read it. A link with `?tab=` imports that tab. A link without a tab imports the body text of all tabs, including nested tabs. Use **Refresh** and **Save** to update this local copy.
- **Text only** — Images, layout and scans are not included. Use OCR on scanned documents first. Check the preview for columns, tables and PDFs with a mix of text and scans.
- **Scope** — Saved text is local to this browser profile and shared across tabs of the current Doc. Checked filenames, notes and text go to the selected model with chat, edits, single and multi-model reviews, iterative reviews and comment replies, including any paid retry you approve. Comprehension tests and intent comparisons exclude attachments. Importing a file makes no model request. Attachments do not go into global writing samples or style learning. Removing one stops future inclusion. Previous answers may still mention it in chat history or posted comments.

### Choosing how much help to get

Set **Writing mode** in the sidebar or Settings. The choice applies to all Docs. Existing chat history survives a mode change. **Review in Doc** posts margin comments in all modes, and replies post when you request them.

- **Coach** (default) discusses your draft and offers example wording on request. Select a passage in Docs, optionally add a direction, then click **Alternatives** to send it for three versions. Compare them with **Your original**. Use **Discuss** or **Another version** to prepare a follow-up you can edit before sending.
- **Sketch** starts with your goal. Click **Sketch**, explain what the passage should accomplish, and send. Ask for **Build outline** and then **Show example** only if helpful. Each step makes a separate model request. You can continue an earlier sketch from its card in chat.
- **Critic** asks the model for questions and feedback only. The plugin disables writing tools and draft changes. Model wording is guided by instructions, so a response can still contain an example.
- **Editor** enables Get Edits and actionable rewrite previews. Only this mode can apply edits, including previously saved previews.

Use **Pin** to keep an alternative or reply in the **Scratchpad** across all tabs of this Doc. Pins stay in this browser profile until you remove them, including after clearing chat. The scratchpad is never automatically sent to a model. The original exchange may still be in chat history. **Discuss** puts the text into the composer for your next message.

### Filling in {tk} markers

Click **{tk}** beside Attach to scan the current Docs tab. Scanning reads the draft without pending suggestions and makes no model call. Use a bare `{tk}`, uppercase `{TK}`, or a short note such as `{tk example}` or `{tk: March attendance}`. Each gap has its own surrounding text and paragraph number.

- Click **Suggest** on one gap or use the batch button for up to eight. Each request shares the current tab’s draft, feedback instructions and enabled attachments with the selected model. Manual requests use your normal billing settings.
- For ongoing suggestions, enable **Auto-suggest on this tab**. This starts with the current gaps. You can close the TK dialog and keep writing with the sidebar open. The **{tk}** badge shows how many are ready. The plugin checks the saved draft about every 12 seconds while visible. It waits for a new or edited gap to appear with the same nearby wording on two scans. Each batch uses subscription allowance. Automatic calls never fall back to OpenRouter. Provider overage settings still apply.
- **Skip** a gap to set it aside or **Restore** it to reconsider. **Try again** requests a fresh answer, useful if you added evidence elsewhere. Switching tabs, closing the sidebar, changing the model, billing, mode, feedback instructions or attachments, or a request failure stops automatic work. Turning it off does not cancel a request already sent.
- **Copy**, **Pin** or **Discuss** an answer. Suggestions and skips live in the open sidebar. Pinned ideas remain in the local scratchpad. TK suggestions never insert text, change a marker or post a comment. Critic mode requests only questions and research leads.
- The model is asked to distinguish wording from factual claims. **Check passage** shows the exact excerpt found in the draft or an attachment for a sourced suggestion. Verify that the passage supports the proposed wording. The feature does not research the web or independently verify facts.

### Getting Suggestions (Editor mode)

1. Open a Google Doc
2. Open the extension sidebar
3. Click **Get Edits**
4. Wait for the model to analyze the document
5. Suggestions appear in the sidebar and are highlighted in the document

### Getting a Human-Like Review

1. Pick a **Reviewer** persona in the sidebar (e.g. Tough editor, Target reader)
2. Optionally add feedback instructions ("focus on the argument in section 2")
3. Click **Review in Doc**
4. The model reads the whole document and returns an overall assessment (summary, what's working, biggest opportunities) in the sidebar
5. Margin comments (praise, questions, confusion, suggestions, pushback) are added as Google Docs comments anchored to the relevant passages — click a quote in the sidebar to jump to it

### Comparing independent reviews

Choose the reviewer persona and any feedback instructions, then click **Multi-model review…**. Choose two or three different models and select one of them to compare the reviews. Select **None** in the third slot to run two. **Run review** sends the same active tab, enabled attachments, feedback instructions and writing preferences separately to each selected model. Check the model list and billing summary before starting.

The comparison model gets the completed reviews in a separate request. Those reviews can contain quotes and details from the draft. The comparison request excludes the original draft, attachments and chat history. Two reviewers use up to three model calls. Three reviewers use up to four. Subscription preferred asks separately for each paid retry. No panel action posts comments or changes your Doc.

Use the reviewer numbers under each observation to check the individual reports. If fewer than two respond, the chosen comparison model fails, or the comparison cannot be read, the completed reviews are still available. **View comparison** reopens the report until you leave this Docs tab, close the sidebar or replace it with another report. The report is kept in memory.

### Reviewing successive drafts

Choose a model and reviewer persona. Open **Iterative review → Start first round**. You can also choose **Track** on an improvement or critical comment from a single or multi-model review. Tracking a point saves it locally for the next round and makes no model request.

Revise the text in Docs, then choose **Review revision**. The reviewer checks previous concerns, including earlier fixes that may have regressed, and identifies new ones. Expand **What changed** for paragraph comparisons. The plugin groups issues by status and keeps the previous round if a response omits or misidentifies a tracked issue. The status is the model’s judgment. Check its explanation against the passages.

Choose **Won’t change** to set aside a concern or **Reopen** to check it again. A dismissed issue stays in its own list. The reviewer receives the text of declined points to avoid repeating them. A model might still raise a similar concern in different words. An unchanged draft skips the model request unless you’ve tracked or reopened feedback.

A round sends the current tab’s text without pending suggestions, the chosen persona, feedback instructions, checked attachments, tracked and declined feedback, and up to 12 changed excerpts (1,200 characters per side). Excerpts may contain text you removed. Each round uses the selected model and billing mode and posts nothing in the Doc.

Local storage holds the most recent reviewed text, comparison excerpts, decisions and up to five rounds of feedback for each Docs tab. **Clear rounds and decisions…** removes that record. Clearing chat and closing the sidebar leave it intact.

### Checking what a reader understands

Open **Comprehension test**. Optionally write down the intended audience, takeaway and desired action, then click **Run blind test**. The selected model sees only the active tab’s text without pending suggestions. The plugin leaves out the document title, other tabs, attachments, feedback instructions, writing samples, chat, earlier readings and your intent. This action makes one request and posts nothing.

Read the interpretation, including what the reader found unclear. **Compare** sends only your stated intent and the latest reading for a separate assessment of what came through, what was missed and what the reader inferred. It does not fetch the document again. After revising, choose **Test again** for a new blind reading. Open **Previous reading** to check what changed. Each step uses the selected model and billing mode.

The two most recent readings and any comparisons, including submitted intent, stay in local browser storage per Docs tab. Unsubmitted intent disappears when the dialog closes. **Clear saved readings…** removes these results without affecting chat or the document.

### Continuing a chat

Ask a follow-up in **Chat** or reopen the sidebar to pick up where you left off.
Each Docs tab has a separate conversation. The last 20 completed exchanges,
including selected passages and proposed rewrites, are saved locally in this Chrome profile and sent
with your next question. The extension fetches the active draft again for each turn.
The trash button clears only the current Docs tab's chat.

### Rewriting a passage in chat (Editor mode)

Ask for a rewrite in **Chat**, for example “Shorten the opening paragraph by a third.” To pick the exact passage, select it in Docs and check the preview under the message box. **Rewrite** fills in a starting prompt you can change before sending.

Compare the original and the revision in the preview. Click **Refine** under any available version to give it another instruction, or ask a follow-up directly. **Copy** copies just the proposed wording. **Apply** checks the live tab and passage, then submits the displayed text as a Google Docs suggestion. Accept or reject it in Docs. Previewing, refining and copying do not change the Doc.

If Google explicitly declines native suggestions, **Replace directly…** offers a separate confirmation showing the exact text change. Confirming changes the shared document immediately. If the result of a write is uncertain, inspect the Doc before requesting a new rewrite.

Ask for one passage per turn. For a missing or repeated phrase, include enough surrounding text to identify it uniquely. If the passage moves, changes, or contains pending suggestions, ask for a fresh rewrite after checking the draft.

### Replying to Comment Threads

1. After someone replies to your comment or an AI comment, click **Check** under
   **Comment replies** in the sidebar. Checking reads the doc's threads without calling the model.
2. Find the opening comment and latest response. Click **Post AI reply** to generate
   and immediately post an AI-labeled response in that thread under your Google account.
3. Click **Check** again after the next human reply to continue the conversation.

The model gets the thread, the quoted passage when available, and document context
from the active Docs tab. Sidebar chat history stays separate. For multi-tab docs,
open the tab containing the passage before posting.

**Reply to all AI threads** skips comments you started manually, even after an AI
reply. Those threads always require an individual click. Resolved threads and
threads with an AI answer as the latest post are skipped. If a thread changes
while a reply is being generated, check again to review the latest response.

### Choosing a Model

Use **Model** in the sidebar to switch immediately, or choose a model in Settings and click **Save Settings**. The choice applies to edits, single and iterative reviews, comprehension tests, comment replies, and chat. The multi-model dialog has its own choices.

- Choose a version such as **Claude Opus 5.6** to keep using that model. Refreshing the list preserves your selection.
- Choose **Claude Opus Latest** or another **Latest** entry to let [OpenRouter follow new versions](https://openrouter.ai/docs/guides/features/latest-resolution) in that family. Settings shows the current catalog target. Account restrictions can affect which version serves a request, and prices can change.
- Subscription clients request the version shown for **Latest** in the cached catalog. A model listed on OpenRouter may be unavailable on your plan. **Check connections** filters the subscription menu to Gemini versions listed by Antigravity for six hours. The client checks availability again before sending text.
- In paid mode, choose **Custom OpenRouter model…** in Settings to search the wider text chat catalog or paste an ID from [OpenRouter](https://openrouter.ai/models).

Opening the sidebar or Settings checks for a new catalog if the last update was at least six hours ago. Both check again while open. Click **Refresh models** in Settings to check immediately. The lookup sends no API key or document text. If OpenRouter is unavailable, the menus use the last saved catalog or the built-in choices.

Comments are signed with the model family that wrote them (e.g. "🤖 Claude (AI)", "🤖 GPT (AI)"), so collaborators can tell which AI left each one.

### Working with Suggestions

Suggestions are written into the document as native Google Docs suggested edits, so you can accept/reject them with the ✓/✗ buttons in the doc like any collaborator's suggestions. The sidebar buttons also work:

- **Accept**: Accepts the suggested edit in the document
- **Reject**: Rejects the suggested edit, keeps original text
- **Discuss**: Opens the chat to ask questions about the suggestion

Programmatic accept/reject uses Docs API endpoints that are currently in Google's Developer Preview program. If your account isn't enrolled, the sidebar will point you to the suggestion's ✓/✗ buttons in the doc instead.

### Using Selection

1. With the sidebar open, select text in the document using the mouse or keyboard.
2. Check the **Selected** preview under Chat. Hover to see the full passage. Click **T** to read the selection again or **×** to remove it from your question.
3. Type your question and send it. Highlighting alone makes no model request.

The selected model receives the whole document alongside your question, with the selected
passage marked in place and its position (paragraph number, position in the document)
called out — so a question about one line is answered in the context of everything
around it, not as standalone text. Very long documents send a large excerpt centered
on the selection instead of the full text.

The preview follows the active selection in the Docs editor, including in documents
rendered on a canvas. Permanent highlight colors do not count as a selection.
The extension does not read the system clipboard. If spacing or capitalization differs
from the saved draft, chat can match the passage approximately.

### Multi-Tab Documents

The extension follows the active tab ID, including nested tabs. An explicit tab that cannot be found stops the action. The first tab is used only when the URL has no tab ID. Edits need a unique, contiguous match in the current tab. Ambiguous passages stay out of the document. Revision checks stop stale writes when another edit changes the document.

## Troubleshooting

### "Auth required" error
- Click the Authorize button to complete Google OAuth
- Make sure your OAuth client ID is correctly configured
- Check that the extension ID matches in Google Cloud Console

### Suggestions not highlighting
- Reload the extension after any code changes
- Check the browser console for errors (right-click sidebar > Inspect)
- Ensure the document hasn't been modified since getting suggestions

### Can't get selected text
- Select text in the body of your Doc and click **T** to refresh the preview.
- If the sidebar says it cannot find a selection, copy the passage and paste it into the chat box while the hint is visible. This attaches it to your question.

### Subscription errors
- Check **Settings → Check connections** and verify the client works from Terminal with the matching subscription.
- For a missing companion, compare the ID in the browser with the ID used in step 4. Reinstall the host after changing the extension path or updating the companion.
- For an unavailable model, pick another version. Missing logins, unavailable models and other client errors do not prompt for a paid retry.

### OpenRouter errors
- Verify your OpenRouter API key (and that the account has credits) is correct in Settings
- Check you have sufficient API credits
- Look at the service worker console for detailed errors

## Development

### Tests

Run these from the repository root with Node.js 24 and Python 3. The test suites use simulated model responses.

```sh
node --test tests/*.mjs
/usr/bin/python3 -B -m unittest discover -s tests -p 'test_*.py'
```

### Making Changes

1. Edit the source files
2. Go to `chrome://extensions`
3. Click the refresh icon on the extension
4. Reload any open Google Docs tabs

### Key Files to Know

- **`lib/google-api.js`**: All Google Docs/Drive API calls. Methods accept optional `tabId` for multi-tab documents.
- **`lib/document-parser.js`**: Converts Google Docs JSON to plain text with position mapping. Handles the `tabs` structure for multi-tab documents.
- **`background/service-worker.js`**: Main logic for getting suggestions, applying changes.
- **`content/content.js`** detects document and tab info. **`content/selection.js`** watches the active editor while the sidebar is connected.
- **`sidebar/sidebar.js`**: UI controller, handles user interactions.

### Google Docs API Notes

- Documents with tabs use `document.tabs[].documentTab.body` instead of `document.body`
- Fetch with `?includeTabsContent=true` to get tab content
- Range/location objects need `tabId` property for multi-tab documents
- Position indices are per-tab, not document-wide
- Edits are applied as native suggestions via `batchUpdate` with `writeControl.writeMode: "SUGGEST"`; created suggestion IDs come back in `suggestionResponses[].createdSuggestionIds`
- Documents are fetched with `?suggestionsViewMode=SUGGESTIONS_INLINE` so indices stay valid for `batchUpdate` while suggestions are pending
- **All programmatic suggestion/comment features** (`writeControl.writeMode: "SUGGEST"`, `insertComment`, `acceptSuggestion`, `rejectSuggestion`) shipped July 2026 as Workspace **Developer Preview** only — they are absent from the public v1 discovery document and the API rejects them for non-enrolled projects. The extension tries them once, caches the result, and falls back to highlight-plus-comment / manual accept-reject in the doc. To get native suggestions, [apply for the Developer Preview Program](https://developers.google.com/workspace/preview) with your Google Cloud project.
- Drive API v3 `comments.create` and `comments.update` **require the `fields` query parameter** — omitting it returns 400 and no comment is created (this silently broke all comments before it was fixed)

## Known Limitations

- **Real-time Sync**: Changes made to the document while suggestions are pending may cause position mismatches.
- **Rate Limits**: Both Google and OpenRouter APIs have rate limits. Large documents may hit these.

## License

MIT
