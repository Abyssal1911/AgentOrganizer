# The relay protocol (VS Code chats)

In a phase relay every agent is an ordinary VS Code chat. Chats message each
other with the agent host's chat tools; the owner watches in the chat list
and the Agent Organizer panel, and can open, steer or stop any chat.

## A run
After planning, the relay runs on its own through up to the charter's steps
per run (default 3; quick steps do not count), one fresh developer chat per
step; then the director
stops for the owner. Owner checks wait until then unless the charter marks
one "stop here". Throwaway copies and probes go in the scratch folder,
`agent-organizer/<project folder>/<phase>/` in the system's temp folder
(Node's `os.tmpdir()`; a blocked write names the full path).

The organizer checks the charter's caps: a step's time cap (active time,
when at least one chat of the phase is working) and the phase's cost cap.
When one is reached, the relay stops for the owner: a hook tells each chat
of the phase once; the developer and auditor stop and report where they are
to the director; the director's messages to other chats and its new chats
are blocked, and it stops for the owner. The owner resumes the relay with
the board's Resume button, which gives the current step a fresh time cap
and lets it finish over the cost cap; the next step is checked again.

## Your place in the organizer
Every chat enters the Agent Organizer, under its phase, by a tag: the
director by its check-in line `[<phase> director]` at the start of a reply
once the phase is named; every other chat by the header of the first
message it receives. Until then the chat sits under "Unsorted", and the
phase's hooks do not apply to it. The first tag sets the chat's phase for
good: a placeholder such as `[Next director]` makes "Next" its phase, and
the hooks then block its writes to the real phase's handoff folder; only a
fresh chat starts under another phase. Claude Code may label a hook's notice
"hook blocking error" after the call went through: it is information, not a
failed call.

## Every message
- **First line, the header:**
  `[<phase> <from> → <to>] reply-to: <your chat link>`
  where the chat doing a step carries its step code after its role, and an
  auditor its number: `[Z2 director → developer Z2a] reply-to: ...`,
  `[Z2 developer Z2a → director] reply-to: agent-host-session://ahp-session/1f0c...`,
  `[Z2 director → auditor 2] reply-to: ...`. The director carries none.
  Get your own link once with `get_current_session` and reuse it. The
  organizer places chats on its board, shows each card's step and mirrors
  every message into `handoff/<phase>/` from this line, so keep it exact. A
  later message whose header carries a new code, or a prompt starting
  "Step <code>:", moves that chat's card to the new step. A quick step's
  code ends in "-quick" (`Z2c-quick`, phase rule 1). A step that turns quick,
  or back, keeps its chat, card and clock; a new quick step ("Step
  Z2d-quick:") takes a fresh chat, like any step.
- **A plan or a report** starts, on the line after the header, with the
  word "Plan" or "Report" ("Plan for Z2a", "Report, round 2"); no other
  message starts so. The organizer counts review rounds by it.
- **Send** with `send_message`: `session` is the other chat's link,
  `delivery: "queue"`. Never `steer`; steering is the owner's.
- **Then end your turn.** The reply arrives as your next message. Do not poll
  the other chat. When a chat ends its turn without answering a message, the
  organizer shows "No reply" to the owner after its no-reply time (10
  minutes by default). A message needs no reply, and raises nothing, when
  it ends with the line `(no reply needed)` (a step's closing approval, a
  holding reply), when you sent it while waiting for the owner, or when you
  next message another chat of the same role (the next step's developer).

## Who talks to whom
- The **director** creates the step and audit chats and talks to all of them.
- The **developer** replies to its director only (the reply-to link).
- The **auditor** saves its report for the owner, then sends the director one
  line: "Audit <n> done; the report is for the owner: handoff/<phase>/audit-<n>.md".

## Creating a chat
The director creates every chat; any chat creates its own successor when it
hands over. A developer creates no other chat in this project: for a probe it
may create one in a throwaway project outside it, named in its approved
plan; a hook blocks the rest. `create_session` with:
- `title`: `<phase> developer: <step>` (or `<phase> auditor <n>`; a
  successor takes its chat's title plus " (2)", " (3)" and so on),
- `relationship: "independent"`,
- `workspace`: the project folder (your working directory),
- `worktree: false`,
- **no `model`**. A created chat runs your model. The tool takes the model
  picker's names, and naming one can move the chat to another provider,
  where the organizer cannot see it. Every relay chat runs on Opus 5.5: a
  hook blocks `create_session` while your last reply ran on another model
  (ask the owner to switch your window to Opus 5.5; right after a switch,
  the first try is still blocked once: try again), and an `Agent` call (a
  subagent) without `model: "opus"`; a fork runs your model and needs none.
  The board warns the owner when a relay chat's reply ran on another model.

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
on question 1; your message is noted"), then the line `(no reply needed)`,
and end your turn again. Act on it
once the owner has answered.

## Handing over
When your chat grows past the size limit, a hook tells you to hand over:
1. Write a handover note: the state, decisions and why, open items, the
   exact next action, files to read. Save it as
   `handoff/<phase>/handover-<role>-<n>.md`, with the next free number.
2. Create your successor with `create_session` as above, with the header
   `[<phase> <role> → <role>] reply-to: <your link>` (with your code after
   each role, if you carry one) and "You continue as the
   <role>; read the charter and <handover file> first".
3. Tell every chat you talk to the new link, with the usual header.
4. End your turn and send nothing more.

**A context exemption.** A developer whose task is very complex, and needs
the context it has built up, may ask the director to work past the limit.
The director grants it with the line `Context exemption: granted`, alone on
a line of its own message; only that counts, and only from the director that
set you up (the chat in your first message's reply-to link) or its
successor. The hook then does not tell you to hand over; it tells you and
the director your size at each new 100k. Put one line, alone, in each
message to the director: `Context exemption: still needed` or
`Context exemption: can hand over`; a hook blocks a message that has
neither, so add it and send again. The director ends it with
`Context exemption: ended`; past the limit, you then hand over as above.
**The hard cap** (500,000 tokens, unless the owner's setting says otherwise)
holds for every chat, exempt or not: past it a hook tells you once to hand
over, and then blocks every call a hand-over does not need, until a turn
ends with the chat back under the cap (after Claude Code summarised it, for
example); past it again, it is told again.
Hand over before the model's context window fills: Claude Code then
summarises the chat on its own (measured near 967k tokens on 1M-token
models, down to about 20k), and the context the exemption kept is lost. On
models with a 200k-token window an exemption does not help: they summarise
before 200k.
