# Relay

A Windows desktop companion to Branchline for talking to Codex and Claude Code across Git repositories. Multiple account profiles, project workspaces, a PM conversation, configurable specialists, real task dispatch, usage windows and provider reset controls. Its charcoal panels, blue accent, Inter and JetBrains Mono fonts follow Branchline's design tokens.

The app was previously called Control Room. Relay keeps its existing executable path, app identity and private data directory so pinned shortcuts, accounts and conversations continue working. The white baton handoff icon shares Branchline?s blue gradient tile. Rebuild all icon sizes from the SVG with `npm run build:icons`.

## Start

Install `dist/Relay-Setup-0.9.0.exe`, then open **Relay** from the desktop or Start menu. `Start-Relay.cmd` (or the existing `Start-ControlRoom.cmd`) also opens the installed app (or the unpacked development build). No browser, terminal or separate Node.js installation is needed for the installed app. Git is required for worktrees and Git review. Codex CLI must be installed; this PC's VS Code Codex extension is also supported. The official Claude Code runtime is bundled.

The app manages its local backend, restores its window position and offers a native repository folder picker. Close an idle window to quit. Closing while tasks or sign-in are active keeps it running in the system tray; double-click the tray icon to return. **Quit** in the tray menu asks before interrupting active work. Official provider sign-in and usage pages still open in your default browser. Accounts, projects and conversations remain in `%LOCALAPPDATA%\ControlRoom`, shared with the earlier local version and preserved on uninstall.

For development, with Node.js 22.12+:

```powershell
npm install
npm start
```

To build the Windows installer, run `npm run build:win`. `npm run build:unpacked` produces `dist/win-unpacked/Control Room.exe`. These are local unsigned builds; no publishing or auto-update is configured. Browser debugging remains available with `npm run start:web` or `Start-ControlRoom.ps1 -Web`; `Stop-ControlRoom.ps1` stops that legacy launcher-owned service. The desktop app uses a private loopback backend; nothing is exposed on the LAN. Stop an older service before launching Relay 0.9.0.

In the packaged Windows app, click **Install update** and choose a trusted `Relay-Setup-<version>.exe` you have already built or received. When Relay is idle, confirm to close it and open the installer. Leave **Run Relay** checked when setup finishes to reopen the app. Copy or send any unsent drafts before updating.

While Relay is open or running in the Windows tray, it sends Windows notifications for approvals, reported blockers, completed replies, review-ready changes, and image approvals or results. Click a notification to open its conversation.

## First use

1. **Accounts → Add account.** Create one named profile for each Codex or Claude account. Click **Sign in**, complete the provider's official browser flow, and refresh the connection. Sign into profiles one at a time; verify the returned email. No existing Codex/Claude credentials are copied. The Claude Code executable is included by the official Agent SDK dependency. Codex is discovered from PATH or the installed VS Code extension.
2. **Projects → Add project.** Create a project profile such as TAOM. Add its Website, Assets and Code repositories using their absolute local folder paths. Git is optional. Plain folders support conversations and specialist tasks in the shared folder. The sidebar selects a project first, then one of its repositories, and remembers the last repository used in each project. Existing repositories appear under **Ungrouped repositories**; use **Projects → Edit / move** to assign them. This preserves their conversations and does not move or rewrite Git files. Accounts are shared; each project can customize its specialist team.
3. **Specialists → Configure.** Select Default team (all projects), or a named project to override its accounts, models and instructions. Use default team removes an override. In particular, assign a Codex account to **UI & experience**. These defaults control PM-dispatched tasks. New-conversation dialogs also allow per-task overrides. Conversations retain their original selection.
4. **New conversation.** Choose the account, specialist and model. A brief is placed in the composer for you to send. Existing repo instructions are respected by the provider client.
5. In a workspace conversation, the **Control tower** dispatches UI & experience for mockups and visual assets, Engineering for code changes, and Research & planning for questions that need investigation. After design or implementation returns results, it assigns Review & quality to inspect the deliverables. **Assign task** is also available for manual dispatch. The PM can run up to three specialists at a time. Git checkouts use separate worktrees from committed HEAD. Plain folders queue tasks while the shared folder is busy. Relay reports queued or approval-blocked work and the PM can pick up its dependencies on a later turn. Review the results before merging.
6. Use **Open in Branchline** in the conversation header to open the session's actual working folder. Tool permission requests appear in the conversation. Choose **Approve once**, or **Allow Relay tools for this conversation** to remember consent for the built-in delegation, status and image tools. You can also enable or revoke it in **Relay tool permissions** in the conversation sidebar. The choice survives restarts and applies only to that conversation. Shell/file/system permissions, other MCP servers and spending ImagineArt credits still require their own approvals. Delegated tasks use your configured AI accounts and their usage.

## Trust and standalone chats (0.9.0)

Use **Standalone chat** in the toolbar, or select **Standalone chats** in the project picker, to talk to a chosen account/specialist without a Git repository. Each chat has a private working folder for requested files and inline images. History, pins, rename, queue, archive and account handoff still work. Repository delegation, worktrees and Git review are available in repository conversations.

Open the settings icon beside a project/repository in **Projects**, or **Conversation permissions → Repository trust / Project trust**. Trust is opt-in and revocable. Project trust covers its registered repositories, including repositories subsequently added to that project; repository trust covers that checkout and Relay-created worktrees. Each conversation keeps its pinned working folder. Redirected checkout roots need fresh consent. Changing trust stops affected active turns; it does not restart them or resend messages. Moving a repository between projects requires its active work to stop first.

For Codex, trust enables local edits and routine commands inside its workspace sandbox; outside writes, protected paths and network escalation can still ask. Relay explicitly configures the Windows sandbox and applies current policy on both new and resumed turns. It checks the provider's effective sandbox before sending a prompt, instead of silently continuing read-only.

For Claude, trust allows Edit/Write/MultiEdit within the canonical checkout (excluding provider/Git settings) and exact common scripts: npm/pnpm/yarn test or run test/build/check/lint/typecheck, cargo test/build/check, dotnet test/build, and git status/diff/log. Commands are anchored to the checkout; arguments, compound shell commands and other tools still ask. **Native Windows Claude project scripts run as your Windows user, without an OS shell sandbox**, so trusted scripts may have effects outside the checkout. Relay tools, third-party MCP tools and ImagineArt credit spending keep separate permissions. Revocation restores normal provider approvals and does not undo finished work.

## Context handovers

When a Codex or Claude turn reaches **150,000 reported context tokens**, Relay prepares a bounded handover of the assignment, recent conversation and reported checks after the turn completes. The continuation keeps the specialist, account, model selection and working folder, and starts a fresh provider conversation through the existing usage queue. The session list shows the latest page of each conversation. Choose a page or use the arrows in **Conversation pages** on the right. In narrow windows, the controls appear above the transcript. Earlier pages remain searchable in History. If the provider doesn't report a usable context count, Relay leaves the conversation in place.

## Compact controls

Common secondary actions use compact line icons with hover tooltips and accessible names: pencil for rename/edit, circular arrow for refresh, archive/restore, specialist settings and queue controls. The conversation header ends with a vertical-ellipsis menu; its commands retain text labels. Escape or clicking outside closes it. Primary creation, confirmation and approval actions retain their wording.

## Names, project teams and queued messages

Use the **pencil icon (Rename)** on an account card or conversation header. Names are display labels; account identity, sign-in, pinned routing and history are retained. The Specialists team selector customizes account/model/instructions per project, with per-role inheritance from the default team. Changes affect new conversations and newly dispatched tasks.

**Queue when available** saves one unsent message on its selected account. Relay starts it only after a recent provider usage check confirms availability, the working folder is free, that account has no other active turn, and the parent has fewer than three active specialists. The queue checks every 30 seconds; unknown usage checks retry no more often than every five minutes. Known exhausted windows wait until their provider reset before checking again. A reset timestamp alone never authorizes sending. Provider reports with missing usage remain queued; you can refresh, or cancel and send explicitly. This version conservatively checks all active reported quota windows.

Queue entries show their reason and next reset when known, with **Pause queue**, **Resume queue** and **Cancel & edit**. Waiting queues keep Relay alive in the tray; quitting and reopening pauses them until you explicitly resume. Usage exhaustion during an already-sent turn is never automatically retried: review the last action, then queue a continuation yourself. PM assignments with known exhausted usage create their isolated worktree and queue the unsent brief; task status reports that wait.

**Use another account** from a queue/usage notice creates a new conversation and a handoff draft for you to review and send. It cancels the original queued message, keeps the actual working folder and starting commit, and copies no provider thread or permission grants. Relay does not switch accounts, consume reset credits, enable paid fallback or merge work automatically.

## Permissions and changes review

**Trust All** is available in **Repository trust** and **Project trust**. It skips routine tool consent for matching conversations and specialists. Claude tool permission callbacks allow commands and edits, and Codex requests its no-approval, unrestricted sandbox mode. Commands can reach files and networks available to your Windows account. Provider-managed restrictions, actual user questions and paid image generation still apply. Existing trust grants continue to use scoped trust until you choose Trust All.

Open **Permissions** (the settings button beside **Changes & results**) in a conversation to inspect Relay tool consent, command rules, file/additional access and image-credit approvals. Eligible local Codex command requests offer **Allow this exact command in this conversation**. This saves the exact command, working directory and approval context for that conversation and account; changed requests ask again. Rules survive restarts, are not inherited by child tasks and can be individually revoked in Permissions. Revocation affects future requests, not commands already running. Commands outside the checkout, remote/network requests, stdin requests, file approvals and extra permissions are not eligible. Claude commands remain one-time approvals in this version. No provider permission mode or repository settings file is changed.

**Changes & results** shows checkout changes, the latest response, reported checkpoint evidence and published images, with links to child task results. Choose **Since starting commit**, **Staged** or **Unstaged**. New conversations record the starting commit; older conversations and unborn repositories can use staged/unstaged views. The starting-commit comparison includes committed task changes. These are checkout differences and may include pre-existing or user edits; Relay does not attribute every file to the agent.

Git reads run only when you open or refresh changes or select a file. Snapshots can become stale while a task runs. Previews are bounded to 256 KB and lists to 400 files; binary files are identified. Open Branchline for larger reviews. External diff, text conversion, filesystem monitor commands and clean filters are disabled during review; filtered files may therefore differ from normal Git output. No stage, commit, revert or merge action is performed by this panel. Reported checks remain agent claims, not independent verification.

## Project task board and coordination

Open **Changes & results** from a conversation to inspect its result and record a review decision. **Request changes** opens the conversation so you can send feedback. Relay compares the checkout before and after each completed turn. An answer with no detected changes needs no review, and a later turn with changes opens a new review. Existing pending changes stay open through informational follow-ups. Decisions do not perform Git operations.

Open **Task board** to see conversations across the selected project, grouped by **Needs attention**, **Working**, **Queued** and **Not started**. Filter by repository or specialist. Cards show the selected account/model, current provider-reported commands/tools, run duration and age of the last update. A reported blocker is distinct from a real approval or usage limit. Current actions are cleared when a turn ends or the app restarts. Older conversations may not have run timing available.

A control tower can assign tasks to any repository in its named project. Its `list_team` tool returns the permitted repository IDs; `assign_task` accepts a target `repoId` and defaults to the current repository. Each specialist stays pinned to its chosen repository, account and model, reads that checkout's instructions, and receives its own worktree. Cross-repository worktrees start from the target repository's committed HEAD. Same-repository automatic tasks retain the parent's committed branch context. Images, progress and explicit result handoffs still reach the original parent conversation.

**Assign task** also offers a repository dropdown and selects an isolated worktree by default. Manual task creation puts the brief in the new conversation for you to send. Ungrouped repositories are not treated as one shared project, and unrelated projects cannot be targeted. Source files are not automatically copied between repositories and results are not automatically merged.

For two independent conversations in the same repository, open **New conversation** and keep **Use a separate Git worktree** enabled. Relay selects it by default when that repository already has a conversation in its main checkout. Each worktree starts from committed HEAD and can run alongside the original checkout. Plain-folder conversations can coexist but take turns using the shared folder.

## Live work updates

Conversations display compact status cards for **Job sent**, **Started**, **Confirmed**, **In progress**, **Checkpoint passed**, **Blocked**, **Needs you** and **Result ready**. Specialists send their updates to their own conversation and the parent control tower, with a **View task** link. Actual provider events supply start, approval, stop, usage-limit and result notices. Agents are instructed to confirm their plan, explain meaningful milestones and provide periodic updates during longer work using `report_progress`.

A passed checkpoint must include the check performed and its observed evidence, shown as a specialist report rather than independent verification. **Result ready** means the response is ready to review; it does not certify task completion. Status updates are ordinary conversation messages and do not request work permissions, run another model turn, or grant access to files or paid generation. Progress summaries arrive when the agent reports them; the app does not invent activity or deadlines while a provider is silent. Updates are saved in conversation history, and resumed Codex/Claude turns receive the reporting instructions.

## Streaming and approvals

Streaming updates preserve message elements, loaded images, expanded tool results and the composer selection. The chat follows new content only while you are at the bottom; scrolling up keeps your reading position, including when images finish loading. Simultaneous provider approvals appear in order with a pending count. Answering one reveals the next, and stopping a task cancels all of its pending requests. Remembered Relay tool consent applies only to built-in Relay tools; command and file permissions remain separate and the approval panel explains this.

## Task templates

Open **Templates** to save repeatable work: a name, conversation title, specialist, brief and optional isolated-worktree preference. Templates can be global or limited to one project; project templates can suggest a repository in that project. You can also use **More (vertical ellipsis) / Save task as template** in a conversation to start from its current draft, queued brief or original request. Review the copied text before saving.

**Use template** opens the normal editable conversation dialog with current specialist account/model settings. Review those settings, create the conversation, then send the draft yourself. Saving or applying a template never calls a model. Templates do not store account credentials, provider threads or permission grants. Editing or deleting a template does not change conversations already created from it. If its repository moves to another project, edit the template before using that repository again.

## Finding conversations

Open **History** to search conversation titles, saved messages and reported evidence. Search is literal and case-insensitive, scoped to the selected project by default, with **All projects**, repository and specialist filters. Tool output and checkout files are not searched. Results show an escaped excerpt; **Open matching message** takes you to the matching message. Fifty results are shown at a time, with more available on demand.

**More (vertical ellipsis) / Archive conversation** hides an idle conversation from the sidebar and task board. History has **Unarchived**, **Archived** and **All conversations** filters. Archive keeps messages, images, pins, routing and working files. Restore before sending again. Active or queued work and pending image approvals in the conversation or its descendant tasks must be resolved first. Archiving applies to the selected conversation only and does not delete or archive its linked tasks. No Git worktree is removed.

Completed specialist tasks drop out of the left session list automatically. Open the PM’s **Specialist sessions** in the right panel to return to a completed chat, or find it in **History**. Tasks that still need attention and conversations with pins or unsent drafts stay visible.

Use the **Specialist** dropdown above the sidebar conversation list to show one role or **All specialists**. The app remembers a separate filter for each repository. Filtering keeps your current conversation and draft open. The pin button beside each conversation moves it into **Pinned**, above recent conversations. Pins are saved with the conversation and survive restarts; pinned conversations still follow the selected repository and specialist filter. Unpinning returns a conversation to its normal recent-activity position.

## Images in conversations

Ask an agent to create a mockup, diagram, screenshot or artwork and **show it in the conversation**. Every role has a `publish_image` tool: it attaches a PNG, JPEG, WebP, GIF or SVG file from that session's working folder (up to 20 MB). The conversation shows an inline preview with **Enlarge**, **Actual size** and **Save image** controls. Images from specialists also appear in their parent control-tower conversation. Saved copies survive source-file changes, deleted worktrees and app restarts.

For generated artwork, connect **ImagineArt** in Accounts using its official browser sign-in, then explicitly select the workspace to bill. Ask Codex or Claude to request an image: `request_image` queues one candidate with its prompt, model and aspect ratio. The conversation (and parent control tower) shows **Approve & generate 1 image** before any generation is submitted. The app saves the result under `.control-room-images` in the session checkout and displays it inline. Image editing and batch/video generation are not exposed in this release. There is no automatic paid API fallback. Exact generation cost and subscription renewal are not reported by this client; the approval discloses that cost is model-dependent. Credit balance is refreshed from the official client. Failed or interrupted submissions are marked uncertain and never automatically retried; check ImagineArt before requesting another generation. A failed image download can be retried without generating again. Unexpected download hosts are blocked and the finished job reference is retained.

Files outside the session's checkout/worktree cannot be attached, and SVG previews are displayed as sandboxed images rather than injected markup.

## Accounts, usage and resets

- Account state, conversation history and provider-managed credentials live under `%LOCALAPPDATA%\ControlRoom`, outside Git. Each profile has its own `CODEX_HOME` or `CLAUDE_CONFIG_DIR`. The app does not parse or copy provider token files.
- After signing out, **Delete profile** removes that local profile and its provider files after confirmation. It does not delete the remote account. Control Room keeps the old conversation records readable, disables resuming those sessions, and requires affected specialists to be assigned a new account. No replacement account is silently selected.
- Subscription labels are taken from the signed-in provider identity (for example ChatGPT Pro Lite, Free or Claude Max), not inferred from usage. Unknown plans are labelled unavailable. No billing price or renewal date is invented.
- The service strips inherited API keys, alternate provider endpoints and provider auth environment variables before launching subscription profiles. Paid extra usage can still be enabled in the provider account itself: inspect its official usage settings if you want subscription-only operation.
- Codex usage comes from `account/rateLimits/read`; Claude usage from its structured `/usage` report. Unknown values stay unknown. Dates are displayed in Europe/Amsterdam. Refresh time is shown. These are provider snapshots, not a guarantee of how many tasks remain.
- Codex reset credits appear only when the installed protocol and account return eligible credit details. The UI shows the provider's reset type/title; not every credit is necessarily a full reset. Type the profile name to redeem. A connection failure keeps the same idempotency key for the next retry. No reset is redeemed automatically.
- Claude reset redemption uses **Usage settings**, where the provider shows availability and completes the action. The browser may be signed into a different account: verify it first. There is no unofficial reset endpoint.
- Running out of usage marks the affected conversation as waiting when the provider emits a quota error. Refresh after reset, then send a continuation. There is no automatic account rotation, paid fallback or cross-provider conversation migration. A task may be explicitly recreated on another account with a handoff brief.
- A later login with a different provider identity cannot resume the old identity's conversation. Start a new conversation or sign back into the original account.

## Verification

```powershell
npm test
npm run check
```

After packaging, run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test-Desktop.ps1` to exercise the actual executable in a fresh temporary data directory. It verifies renderer readiness, local fonts, signed-out provider clients and the bundled MCP bridge without using an account allowance. Test artifacts remain in the reported temporary directory for diagnosis.

Tests cover account isolation, routing, profile deletion, interrupted-session recovery, missing usage data, reset eligibility and idempotent retry, localhost/CSRF boundaries, checkout conflicts, scoped PM capabilities, approvals and JSON-RPC lifecycle. Automated tests use simulated accounts and no paid inference. Two real Codex account connections and a real PM-to-specialist task were checked separately. Signed-in Claude and actual reset redemption remain unverified. See `docs/verification.md` for the latest evidence.

## Configuration

Optional environment variables: `CONTROL_ROOM_PORT`, `CONTROL_ROOM_DATA`, `CONTROL_ROOM_CODEX` (executable path), `CONTROL_ROOM_CLAUDE` (official executable override), and `CONTROL_ROOM_BRANCHLINE` (defaults to `R:\Branchline\branchline.exe`). Keep profile directories private. Do not bind the service to a public interface without a separate authentication design.

See [architecture](docs/architecture.md) for the separation from Branchline, handover-derived working conventions, provider references and implementation boundaries. This is an independent app, not an OpenAI or Anthropic product.
