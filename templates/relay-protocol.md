# The relay protocol (VS Code chats)

In a phase relay every agent is an ordinary VS Code chat. Chats message each
other with the agent host's chat tools; the owner watches in the chat list
and the Agent Organizer panel, and can open, steer or stop any chat.

## A run
After planning, the relay runs on its own through up to the charter's steps
per run (default 3), one fresh developer chat per step; then the director
stops for the owner. Owner checks wait until then unless the charter marks
one "stop here". Throwaway copies and probes go in the scratch folder,
`agent-organizer/<project folder>/<phase>/` in the system's temp folder
(Node's `os.tmpdir()`; a blocked write names the full path).

## Your place in the organizer
Every chat enters the Agent Organizer, under its phase, by a tag: the
director by its check-in line `[<phase> director]` at the start of a reply
once the phase is named; every other chat by the header of the first
message it receives. Until then the chat sits under "Unsorted", and the
phase's hooks do not apply to it.

## Every message
- **First line, the header:**
  `[<phase> <from> → <to>] reply-to: <your chat link>`
  for example `[Z2 developer → director] reply-to: agent-host-session://ahp-session/1f0c...`.
  Get your own link once with `get_current_session` and reuse it. The
  organizer places chats on its board and mirrors every message into
  `handoff/<phase>/` from this line, so keep it exact.
- **Send** with `send_message`: `session` is the other chat's link,
  `delivery: "queue"`. Never `steer`; steering is the owner's.
- **Then end your turn.** The reply arrives as your next message. Do not poll
  the other chat; if a reply never comes, the organizer shows it to the owner.

## Who talks to whom
- The **director** creates the step and audit chats and talks to all of them.
- The **developer** replies to its director only (the reply-to link).
- The **auditor** saves its report for the owner, then sends the director one
  line: "Audit <n> done; the report is for the owner: handoff/<phase>/audit-<n>.md".

## Creating a chat
The director creates every chat; any chat creates its own successor when it
hands over. `create_session` with:
- `title`: `<phase> developer: <step>` (or `<phase> auditor <n>`; a
  successor takes its chat's title plus " (2)", " (3)" and so on),
- `relationship: "independent"`,
- `workspace`: the project folder (your working directory),
- `worktree: false`,
- **no `model`**. A created chat then runs your model, and the owner can
  change it in that chat's window (untested guess). Naming a model can move
  the chat to another provider, where the organizer cannot see it.

The prompt starts with the header, then: the step prompt; "Read
`.claude/agent-organizer/phase-rules.md`, `.claude/agent-organizer/relay-protocol.md`
and `.claude/agent-organizer/<role>.md` first"; and the charter's path. One
fresh developer chat per step.

## Stopping for the owner
Ask in plain text, in your chat: first the header
`[<phase> director → owner]`, then numbered questions with lettered options
and a fill-in ("c) other: ___"). Then end your turn and send nothing else.
Reason: the owner answers in their own words, and the header lets the
organizer show the owner that you are waiting. It counts only on a first
line; quoted inside other text, it is ignored.

While you wait, another chat's message can still start your next turn: a
queued message starts any chat that has ended its turn (checked 2026-12-11).
If that happens, do not act on it. Reply in one line ("Waiting for the owner
on question 1; your message is noted") and end your turn again. Act on it
once the owner has answered.

## Handing over
When your chat grows past the size limit, a hook tells you to hand over:
1. Write a handover note: the state, decisions and why, open items, the
   exact next action, files to read. Save it as
   `handoff/<phase>/handover-<role>-<n>.md`, with the next free number.
2. Create your successor with `create_session` as above, with the header
   `[<phase> <role> → <role>] reply-to: <your link>` and "You continue as the
   <role>; read the charter and <handover file> first".
3. Tell every chat you talk to the new link, with the usual header.
4. End your turn and send nothing more.
