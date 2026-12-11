# Agent Organizer plan

A VS Code panel that organizes the director, developer and auditor chats of a
project, which run phases as ordinary VS Code chats messaging each other.

## Decisions (2026-12-11)
- The organizer is a VS Code extension (a panel in the activity bar). VS Code
  stays the workbench for files, git, diffs and the source control graph; the
  organizer only shows what VS Code can't.
- Phases run as a relay of VS Code chats on GitHub billing
  (`docs/phase-relay-plan.md`). Until 2026-12-11 there was also an Agent SDK
  conductor on the owner's Anthropic key; see "Removed" below.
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

## Phase relay (built 2026-12-11, not yet trialled)
- Autonomous phases as ordinary VS Code chats that message each other: see
  `docs/phase-relay-plan.md` for the design, the step 0 results and what
  changed from the plan. Code in `src/relay/`, templates in `templates/`.

## Panel layout and notifications (built 2026-12-11)
- Projects come only from the setting `agentOrganizer.projectFolders` (folder
  paths); the selected one is the panel's title with its list price, then the
  legend, **Copy director prompt** (`templates/director-prompt.md`, no fill-in:
  the director asks which phase and checks in with `[<phase> director]`) and
  **Set up phase relay**.
- A status strip above the phases: waiting for you, needs hand-over, working,
  stalled? (mid-turn, nothing new for 10 minutes), idle; from each
  transcript's `stop_reason`, interruptions, pending AskUserQuestion calls and
  relay `→ owner` headers. Chats past the limit get **Copy hand-over prompt**.
- Every listed project is read in the background (the extension starts with
  VS Code), so a pop-up and a status-bar count tell the owner when a chat
  waits for them, a relay chat passes the limit, or a message reaches a
  waiting chat.

## Removed (2026-12-11)
- The Agent SDK conductor: a background process per phase run on the owner's
  Anthropic key, with an approval gate in the panel, an "only when needed"
  mode, budgets, and a run window showing the run like a chat. The owner
  prefers VS Code's own chats; the relay replaced it. Its hard-rule guard
  lives on as the relay's hook (`src/relay/guard.ts`). Git history keeps the
  rest (last in v0.5.0).

## Later
- The relay trial in a sandbox project (`docs/phase-relay-plan.md`, step 4).
- New-project wizard: an idea chat, then a project created with rules, scope,
  plan, decisions and role files distilled from ZombieRTS2's lessons.
