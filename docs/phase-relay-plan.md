# Phase relay plan: autonomous phases in VS Code chats

Status: planned 2026-12-11, not built. Written for the chat that implements
it; read `docs/plan.md` first for what exists.

## The owner's design (2026-12-11)

The organizer works on one phase at a time; nothing runs between phases.

1. **Planning.** The owner talks with the director in a normal VS Code chat.
   The director builds context on the project, pulling files in with the
   owner's permission, and together they form the phase plan.
2. **Hand-over of control.** With the owner's permission the director takes
   over and runs the phase on its own. It stops when a plan doesn't work or
   when a change is needed that only the owner can decide.
3. **Each step.** The director messages a developer chat. The developer
   posts a plan and sends it back; the director approves it or asks for
   changes. Once approved, the developer builds, then sends its report to
   the director, which approves it or asks for fixes.
4. **The end.** When the director approves the last report, an audit runs.
5. **Strictness.** The strictness of ZombieRTS2's rules and the limits on
   the director become templates, picked per phase.

All agents are ordinary VS Code chats, billed to the owner's GitHub plan.
They message each other with the agent host's chat tools, which every chat
has (verified 2026-12-11: a chat created with `create_session` had
`send_message`, `create_session`, `get_session_context` and `list_sessions`,
and its queued message arrived in the target chat once that chat was free).

The Agent SDK conductor and the run window stay as they are, as the
optional fully unattended mode on the Anthropic key. Don't extend them here.

## Decisions

### 1. The phase charter is the grant of control
Planning ends with `handoff/<phase>/charter.md`, written by the director and
approved by the owner in the chat ("approved: take over"). Nothing runs
autonomously without an approved charter. It holds:
- goal and steps (each step one developer chat);
- strictness level (light, standard, strict) and any per-step override;
- what the director may decide alone, and the stop list (below);
- limits: review rounds per plan or report, and an optional cost or time cap;
- what the owner wants to see: eye tests, the merge;
- when the auditor checks in (default: at the end only).

The charter is the anchor for every later chat: a fresh director (after a
handover) and the auditor read it first.

### 2. Approval can be delegated
ZombieRTS2's `CLAUDE.md` and its memory note `approval-before-changes` say
the developer waits for the owner's "approved". That would stall every
autonomous step (the T0 test's step prompt told the developer to follow the
approval gate). Templates say instead: **approval comes from the owner, or
from the director when an approved charter grants it.** Changing
ZombieRTS2's files needs the owner's approval, since it's their project.

### 3. The director's limits (all levels)
From today's chats and the U1d audit:
- **Reviewer, not mechanic.** When something fails, it asks the developer
  for the measured cause and options and judges them. A mechanism it
  suggests is measured first or labelled "untested guess".
- **Decides technical questions only** (code structure, tests, pass marks,
  measurements, line counts). It answers the developer's lettered questions
  **in words**, never letters alone (today the letters of one question meant
  different things in the director's and the developer's chats).
- **Changes nothing in the project**; throwaway copies outside it only.
- **Every condition it adds names the risk it guards**; none for polish.
- **Reads messages, not chats**: the developer's plan or report arrives as
  a message, and code is reviewed through `git diff` and line ranges.

### 4. When the director stops for the owner
Always:
1. Anything about what the player sees or how the game plays: behaviour,
   speeds, feel, look, step order. (Today the owner overruled the director
   on all three such calls: paint over zombies, zombie speed, U2 versus Z1.)
2. Any change to the charter, `docs/scope.md`, or the order in `docs/plan.md`.
3. A correctness check that still fails after the developer's measured fix.
4. More review rounds on one plan or report than the charter allows.
5. A cost or time cap reached; a chat that must hand over but can't.
6. Eye tests, merges and pushes.
7. The director is unsure.

Never stop for: test-helper bugs that change no mark, timing noise within
2x headroom, line overruns within the level's allowance, wording.

To stop, the director ends its turn with the question for the owner
(numbered, lettered options plus a fill-in) and sends nothing. VS Code then
shows the chat as waiting for input, and the organizer flags it.

### 5. The auditor reports to the owner
At the end (and at any check-in the charter sets), the director creates an
auditor chat. The auditor reads the charter, the mirrored messages in
`handoff/<phase>/` and `git log`/`git diff`, not the chats. Its report goes
to the **owner**, not the director, because it judges the director's calls
too.

### 6. Message protocol
Every agent-to-agent message starts with one header line:

```
[Z2 developer → director] reply-to: agent-host-session://ahp-session/<id>
```

then the body. `send_message` with `delivery: "queue"` (never `steer`; the
owner steers). The director creates one fresh developer chat per step with
`create_session` (`relationship: "independent"`, the project folder,
`worktree: false`, the model the charter names). Its first prompt is the step
prompt with the header, the developer role text, the strictness text, the
relay protocol and the director's link. A chat past the size limit writes a
handover, creates its successor with the same header, and tells its
counterpart the new link.

### 7. Strictness levels
Drafted from ZombieRTS2's `CLAUDE.md`, the director's memory notes and the
U1d audit (which found that hours went to timing noise and to per-order
marks, not to quality). The owner reviews the three texts before first use.

| | light | standard | strict |
|---|---|---|---|
| For | display, tools, input, docs, UI | most gameplay steps | core simulation: pathfinding, determinism, flow fields, anything in the state hash |
| Plan before building | short: files and what changes | the `CLAUDE.md` plan list | plan list + published method with source + a probe for performance work |
| Questions when unclear | yes | yes | yes |
| Tests | existing suite passes; new tests only for correctness the step creates | correctness checks with hard marks; times reported, no marks | test first, seen failing; hard correctness marks; time marks with 2x headroom |
| Line estimate | none | reported | per step; stop over +20% for the step as a whole (not per file: Z1's 5–18-line file overruns were noise) |
| Clean-code rules | all | all | all |
| Review rounds before asking the owner | 2 | 3 | 4 |

The clean-code rules (no one-off code, no dead code, files under ~400
lines, tunables in data) and the architecture rules stay at every level:
they protect the project, not the step.

### 8. Hard rules as hooks, if VS Code chats run them
The conductor's guard (`src/conductor/guard.ts`) becomes a hook script
installed in the project's `.claude/settings.json`: no git push, merge,
rebase, clean, reset --hard or branch deletion; the director and auditor
write nothing in the project. A second hook nudges a chat past the size
limit to hand over (Stop hook: read `transcript_path`, and when the latest
context is over the limit, block the stop with "write your handover and
create your successor"). Both depend on check 0a/0b below.

### 9. The organizer is the dashboard
Nothing here needs the extension to send messages; the chats do that. The
extension:
- reads relay messages from the transcripts (each `mcp__host__send_message`
  tool call holds the target and the full text) and mirrors them into
  `handoff/<phase>/NNN-<from>-<to>.md`, so the auditor reads files and the
  owner has a record;
- shows a phase view: charter status, the phase's chats with **Open chat**,
  the relay timeline (who sent what to whom, with time and +/-), review
  rounds per step, and alerts: waiting for the owner, over the size limit,
  more rounds than the charter allows, cache cold;
- places chats by their header tag on the board (the tag must accept any
  phase name, not only step codes like Z2; the T0 test's `[Phase-T0
  director]` landed in Unsorted), and draws the relay links between them;
- drops a leading "Phase" from phase names (the T0 test became "Phase
  Phase-T0").

## Build order

**0. Checks first** (cheap, in the AgentOrganizer folder, never ZombieRTS2;
a throwaway chat each, deleted after):
- 0a. Do VS Code chats run project hooks? A PreToolUse hook in
  `.claude/settings.local.json` that blocks `echo organizer-hook-test`;
  a throwaway chat is asked to run it.
- 0b. Can a Stop hook make a VS Code chat continue with an instruction?
- 0c. Does `create_session` accept the model names the charter will use?
- 0d. A message queued to a chat waiting for the owner: does it start the
  next turn by itself, and does the owner's own message still work?
Fallback if 0a fails: the rules live in the role texts only, and the
organizer detects breaches afterwards from transcripts (git push in a Bash
call, project edits by a director or auditor) and raises an alert.

**1. Templates** in `templates/` here: relay protocol, director, developer
and auditor role texts, the three strictness texts, the charter template,
and the `/director` slash command (`.claude/commands/director.md`, taking the
phase name). Owner reviews them.

**2. Project setup command**, "Agent Organizer: Set up project for phase
relay": copies the templates into the project (`.claude/commands/`,
`.claude/agent-organizer/`), installs the hooks (showing the owner the
settings change first), and lists project rules that conflict with
delegation (for ZombieRTS2: `CLAUDE.md`'s approval gate and the
`approval-before-changes` memory note) for the owner to approve changes to.
Point the SDK conductor's role files at the same folder so both modes share
them.

**3. Organizer**: relay capture and mirroring, phase view, alerts, the tag
and phase-name fixes. Tests on transcript fixtures with `send_message` calls.

**4. Trial**: a small real phase in ZombieRTS2 at light strictness with the
owner watching (the README line, or U2), then a standard phase.

## Risks
- The chat tools are new and less documented than the SDK; they may change.
- There is no hard spending cap on GitHub billing: only review-round limits,
  the charter's caps and the organizer's alerts.
- The director's planning chat is already large when it takes over (today's
  director started at 56k tokens before any work). The charter plus a
  handover keeps a fresh director cheap.
- Two chats could bounce messages; the round limits and the organizer's
  alert are the guard, and the owner can steer or stop any chat.

## Open questions for the owner
1. The three strictness levels as above, or different splits?
2. Auditor check-ins: only at the end, or also after each step at strict?
3. Developer model: same as the director (Opus), or Sonnet for light steps?
4. ZombieRTS2's `CLAUDE.md` and memory notes: change them for delegation
   when the project is set up, or keep a separate rules file for phases?
