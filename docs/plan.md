# Agent Organizer plan

A VS Code panel that organizes the director, developer and auditor chats of a
project, and later runs whole phases on its own through the Claude Agent SDK.

## Decisions (2026-12-11)
- The organizer is a VS Code extension (a panel in the activity bar). VS Code
  stays the workbench for files, git, diffs and the source control graph; the
  organizer only shows what VS Code can't.
- Automated phases run on the Claude Agent SDK with the owner's Anthropic API
  key. The conductor is a background program, not a chat, so closing a VS Code
  window does not stop a phase. Ad-hoc VS Code chats stay on GitHub billing.
- Agents hand work to each other through files in `handoff/<phase>/`, never by
  reading each other's whole chats.

## Data sources (read-only)
- Transcripts: `~/.claude/projects/<slug>/<sessionId>.jsonl`, where the slug is
  the project path with every non-alphanumeric character replaced by `-`. Each
  assistant line carries `message.usage`; lines that share a `message.id` are
  one model call.
- Chat titles: VS Code keeps one `session.db` (SQLite) per chat under
  `%APPDATA%/Code/agentSessionData/<id>/`. Table `session_metadata` holds
  `customTitle` and `defaultChatProviderData.sdkSessionId` (the transcript id).

## Stage 1: organizer, read-only (built 2026-12-11)
- Board grouped by phase (`Z1`, `U1`, ...), with director, developer and auditor
  columns. A second chat for the same role stacks under the first.
- Role from the first message: an explicit tag `[Z1 developer]` wins; then
  "You are the director"; then "audit"; then "step X" means developer.
- Phase: from the step named in the first message; directors and auditors
  without one take the phase of the developer chat they overlap most in time.
  The owner can override role and phase per chat.
- Per chat: context size now (colour: green, amber at 150k, red at 250k,
  configurable), peak, calls, tokens, estimated cost at list price, idle time,
  and a 5-minute countdown from the last model call (when the request was
  sent) that turns into "cache cold".
- Lines changed: counted from each Edit/Write result (`toolUseResult`:
  `structuredPatch` lines, or the content of a created file), only for files
  inside the chat's working directory, so probes and memory notes don't count.
  Shell-made changes are not counted. Column headers total them per role; a
  director or auditor with any project edit gets an "edited the project" chip.
- Buttons: copy the chat's last reply; open the chat in VS Code's chat window
  (`agent-host-session://ahp-session/<id>`, the link VS Code's own chat list
  uses), or show the last reply for chats VS Code doesn't hold.

## Stage 2: conductor, semi-automatic (built 2026-12-11)
- `src/conductor/main.ts` runs as its own process (VS Code's runtime with
  `ELECTRON_RUN_AS_NODE`), one per phase run, detached from the window. The
  Agent SDK (about 300 MB) is installed with npm into the extension's global
  storage on first use, not shipped in the extension.
- Files in `<project>/handoff/<phase>/`: `000-owner.md` (the brief),
  numbered replies (`001-director.md`, `002-developer.md`, ...,
  `NNN-<role>-handover.md`), `state.json` (written only by the conductor),
  `decision.json` (written only by the organizer), `conductor.log`.
  `handoff/roles/<role>.md` holds the owner's notes added to every new session
  of that role. `/handoff/` is added to `.git/info/exclude`.
- Routing: the developer always answers the director; the auditor reports to
  the owner; the director ends each reply with `@@TO developer`,
  `@@TO new-developer` (fresh session for a new step), `@@TO owner`,
  `@@TO auditor` or `@@PHASE-DONE`. Text above the line is commentary for the
  owner. Every message waits for the owner: send (edited or not), send a note
  back to the sender, answer, finish, or stop.
- Session size: before a delivery, a session whose context is past
  `limitTokens` writes a handover note and a fresh session continues from it.
- Hard rules in code (a PreToolUse hook): no git push, merge, rebase, clean,
  reset --hard or branch deletion; only the developer writes in the project;
  outside it, writes go only to the phase's scratch folder or the project's
  memory notes. Budget per phase (USD) and messages per phase stop the run.
- Billing: the launcher strips inherited `ANTHROPIC_*` and cloud-provider
  variables and sets the owner's key from VS Code secret storage; each session
  must report `apiKeySource: ANTHROPIC_API_KEY` or the conductor stops it.

## Run window (built 2026-12-11)
- An editor tab per run (`src/runWindow.ts`, `media/run.js`), opened from the
  run card and when a phase starts. The feed is built from the run's session
  transcripts (`src/timeline.ts`): one card per turn with sender, model, time
  worked, tool calls, files changed (+/- with a per-file hover list), the
  message and the report in brief, and every step. Clicking an edit opens a
  VS Code diff rebuilt from the edit's record (`originalFile` plus the
  change, or its patch hunks).
- The dock holds the approval gate and a message box: pick an agent, add file
  paths, send. While an agent works, sending stops it and sends the owner's
  message instead (`interrupt`); while a message waits, it replaces that
  message; when the conductor isn't running, acting resumes the run.
- `handoff/<phase>/control.json`, written by the window and read by the
  conductor before each step: approve every message or only when needed
  (stage 3), pause at each new step, and a model per agent.

## Stage 3: unattended phases (switch built 2026-12-11)
- "Only when needed" sends agent-to-agent messages without the owner.
  Questions for the owner (`@@TO owner`), the phase's end, auditor reports,
  errors, budget and message limits always stop; new step prompts stop too
  unless the owner turns that off. The eye test and merge stay with the owner.

## Later
- Phase relay: autonomous phases run as ordinary VS Code chats that message
  each other. Planned in `docs/phase-relay-plan.md` (next to build).
- New-project wizard: an idea chat, then a project created with rules, scope,
  plan, decisions and role files distilled from ZombieRTS2's lessons.
- Run window: live streaming text, images and file contents as attachments.
