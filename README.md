# Control Room

A local companion to Branchline for talking to Codex and Claude Code across Git repositories. Multiple account profiles, a PM conversation, configurable specialists, real task dispatch, usage windows and provider reset controls.

## Start

On this PC, double-click `Start-ControlRoom.cmd`. It starts the local service without a console window and opens http://127.0.0.1:4317. It reuses an existing Control Room service on that port.

From a terminal, with Node.js 22+:

```powershell
npm install
npm start
```

Open the printed local URL. `Stop-ControlRoom.ps1` stops a launcher-owned service; Ctrl+C stops `npm start`. The app uses localhost, not hosted Sites. Nothing is published or exposed on the LAN.

## First use

1. **Accounts → Add account.** Create one named profile for each Codex or Claude account. Click **Sign in**, complete the provider's official browser flow, and refresh the connection. Sign into profiles one at a time; verify the returned email. No existing Codex/Claude credentials are copied. The Claude Code executable is included by the official Agent SDK dependency. Codex is discovered from PATH or the installed VS Code extension.
2. **Add repository.** Enter an absolute local Git checkout path. The app does not import projects automatically or rewrite their instructions.
3. **Specialists → Configure.** Pick account and model defaults. In particular, assign a Codex account to **UI & experience**. These defaults control PM-dispatched tasks. New-conversation dialogs also allow per-task overrides. Conversations retain their original selection.
4. **New conversation.** Choose the account, specialist and model. A brief is placed in the composer for you to send. Existing repo instructions are respected by the provider client.
5. **Assign task**, or ask the **Control tower** to delegate. PM tools can list configured roles, launch up to three specialist tasks, and retrieve results. Automatically dispatched specialists receive separate Git worktrees from committed HEAD. They do not inherit uncommitted changes or ignored dependencies. Review the result and changes before merging; there is no automatic merge or push.
6. Use **Open in Branchline** in the conversation header to open the session's actual working folder. Tool permission requests appear in the conversation. Approvals are for one action only.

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

Tests cover account isolation, routing, profile deletion, interrupted-session recovery, missing usage data, reset eligibility and idempotent retry, localhost/CSRF boundaries, checkout conflicts, scoped PM capabilities, approvals and JSON-RPC lifecycle. Automated tests use simulated accounts and no paid inference. Two real Codex account connections and a real PM-to-specialist task were checked separately. Signed-in Claude and actual reset redemption remain unverified. See `docs/verification.md` for the latest evidence.

## Configuration

Optional environment variables: `CONTROL_ROOM_PORT`, `CONTROL_ROOM_DATA`, `CONTROL_ROOM_CODEX` (executable path), `CONTROL_ROOM_CLAUDE` (official executable override), and `CONTROL_ROOM_BRANCHLINE` (defaults to `R:\Branchline\branchline.exe`). Keep profile directories private. Do not bind the service to a public interface without a separate authentication design.

See [architecture](docs/architecture.md) for the separation from Branchline, handover-derived working conventions, provider references and implementation boundaries. This is an independent app, not an OpenAI or Anthropic product.
