# Phase relay plan: autonomous phases in VS Code chats

Status: planned 2026-12-11; steps 0 to 3 built the same day, step 4 (the
trial) not yet run. Read `docs/plan.md` first for what exists. Where the build
differs from the plan below, "Step 0 results" and "As built" at the end say
so and why.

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
5. **Rules.** ZombieRTS2's rules and the limits on the director become one
   reusable template, not tied to ZombieRTS2.

All agents are ordinary VS Code chats, billed to the owner's GitHub plan.
They message each other with the agent host's chat tools, which every chat
has (verified 2026-12-11: a chat created with `create_session` had
`send_message`, `create_session`, `get_session_context` and `list_sessions`,
and its queued message arrived in the target chat once that chat was free).

(The plan kept the Agent SDK conductor as an optional unattended mode; the
owner removed it, with the run window, on 2026-12-11. See "As built".)

## Decisions

### 1. The phase charter is the grant of control
Planning ends with `handoff/<phase>/charter.md`, written by the director and
approved by the owner in the chat ("approved: take over"). Nothing runs
autonomously without an approved charter. It holds:
- goal and steps (each step one developer chat);
- extra rigor for steps that need it (see 7), each naming the risk it guards;
- what the director may decide alone, and the stop list (below);
- limits: review rounds per plan or report (default 3), and an optional cost
  or time cap;
- what the owner wants to see: eye tests, the merge;
- any mid-phase audit the owner wants (the auditor always runs at the end,
  and the director may call it in between when it judges it useful).

The charter is the anchor for every later chat: a fresh director (after a
handover) and the auditor read it first.

### 2. Approval can be delegated
ZombieRTS2's `CLAUDE.md` and its memory note `approval-before-changes` say
the developer waits for the owner's "approved". That would stall every
autonomous step (the T0 test's step prompt told the developer to follow the
approval gate). The phase rules template says instead: **approval comes
from the owner, or from the director when an approved charter grants it.**
The template sits in the organizer's own folder in a project; a project's
`CLAUDE.md` is not edited. ZombieRTS2 is not touched at all until the
organizer is finished (owner, 2026-12-11); a project whose `CLAUDE.md`
conflicts gets that listed for the owner at setup.

### 3. The director's limits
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
4. More review rounds on one plan or report than the charter allows
   (default 3).
5. A cost or time cap reached; a chat that must hand over but can't.
6. Eye tests, merges and pushes.
7. The director is unsure.

Never stop for: test-helper bugs that change no mark, timing noise within
2x headroom, small line overruns, wording.

To stop, the director ends its turn with the question for the owner
(numbered, lettered options plus a fill-in) and sends nothing. VS Code then
shows the chat as waiting for input, and the organizer flags it.

### 5. The auditor reports to the owner
At the end of every phase, and mid-phase when the director judges it useful
or the charter or owner asks, the director creates an auditor chat. The auditor reads the charter, the mirrored messages in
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
`worktree: false`, no model: a created chat uses its creator's model, so
every chat runs the model the owner picked for the director, and the owner
can change any chat's model in its chat window; default Opus 5.5). Its first
prompt is the step prompt with the header, pointers to the phase rules and
the developer role text (read from files, not pasted into every prompt), the
relay protocol and the director's link. A chat past the size limit writes a
handover, creates its successor with the same header, and tells its
counterpart the new link.

### 7. One rule set, with extras per step
Agreed with the owner (2026-12-11): one universal rule set instead of
strictness levels. Levels add rule text to every chat and make agents decide
which level a change falls under; what really varied in ZombieRTS2 was which
checks a step needs, not how strict to be overall. The U1d audit found hours
lost to timing noise and per-order marks, not to quality.

**Base phase rules** (one short file at ZombieRTS2's "standard" level, each
rule with its reason; agents read the file, prompts point to it):
- Plan before building, approved by the owner or the chartered director.
- Ask when something is unclear: numbered questions, lettered options plus
  a fill-in; answers given in words.
- Clean code: no one-off code, no dead code, extend before adding a copy,
  files under ~400 lines and functions under ~50, tunables in data.
- Tests guard correctness with hard marks. Times and single worst cases are
  reported, not marked, because timings vary up to 2x between runs.
- Never say something works unless it was run.
- The report: what was built, each check and its result, the diff line
  count, what the owner should test by eye, known issues.
- The stop list from 4.

**Extras per step**: the director adds these to a step prompt only when the
step needs them, each naming the risk it guards: test first and see it fail;
a probe before planning (performance work); time marks with 2x headroom; a
line estimate with a stop at +20% for the step as a whole (not per file:
Z1's 5 to 18-line file overruns were noise).

Project-specific rules (architecture, determinism) stay in the project's own
`CLAUDE.md`, which every chat reads anyway.

Prompting style for all templates: short rules with their reasons, concrete
examples from real incidents, positive instructions, no shouting. Absolute
limits are enforced by hooks (8), not by stronger wording.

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
- 0c. Does a chat created with `create_session` and no model use its
  creator's model, and can the owner change it in that chat's window?
- 0d. A message queued to a chat waiting for the owner: does it start the
  next turn by itself, and does the owner's own message still work?
Fallback if 0a fails: the rules live in the role texts only, and the
organizer detects breaches afterwards from transcripts (git push in a Bash
call, project edits by a director or auditor) and raises an alert.

**1. Templates** in `templates/` here: the base phase rules, the relay
protocol, director, developer and auditor role texts, the charter template,
and the `/director` slash command (`.claude/commands/director.md`, taking the
phase name). Owner reviews them.

**2. Project setup command**, "Agent Organizer: Set up project for phase
relay": copies the templates into the project (`.claude/commands/`,
`.claude/agent-organizer/`), installs the hooks (showing the owner the
settings change first), and lists project rules that conflict with
delegation (such as ZombieRTS2's approval gate) without changing them.
Point the SDK conductor's role files at the same folder so both modes share
them.

**3. Organizer**: relay capture and mirroring, phase view, alerts, the tag
and phase-name fixes. Tests on transcript fixtures with `send_message` calls.

**4. Trial** in a new sandbox project (for example `Home/RelaySandbox`, a
tiny project made for the trial), with the owner watching: one small phase,
then one with a correctness check and a mid-phase audit. ZombieRTS2 is not
used until the organizer is finished.

## Risks
- The chat tools are new and less documented than the SDK; they may change.
- There is no hard spending cap on GitHub billing: only review-round limits,
  the charter's caps and the organizer's alerts.
- The director's planning chat is already large when it takes over (today's
  director started at 56k tokens before any work). The charter plus a
  handover keeps a fresh director cheap.
- Two chats could bounce messages; the round limits and the organizer's
  alert are the guard, and the owner can steer or stop any chat.

## The owner's answers (2026-12-11)
1. One universal rule set with extras per step, not strictness levels (7).
2. The auditor always runs at the end; the director may also call it when
   needed (5).
3. All chats default to Opus 5.5; the owner picks models in the chat window.
   The director passes no model when it creates chats (6).
4. ZombieRTS2 is not touched until the organizer is finished; the trial uses
   a sandbox project (build order 4).

## Step 0 results (2026-12-11)
Run in the AgentOrganizer folder with throwaway chats, all deleted after.
- **0a, hooks: yes.** A PreToolUse hook in `.claude/settings.local.json`
  blocked `echo organizer-hook-test` in a chat created with `create_session`,
  and showed the hook's reason to the chat. A running chat picked up the new
  settings without a restart.
- **0b, Stop hook: yes.** A Stop hook returning `decision: block` with a reason
  made the chat continue with the instruction; the second stop came with
  `stop_hook_active: true`, so the hook can avoid loops.
- **0c, model: as planned.** A chat created with no model ran
  `claude-opus-5-5`, its creator's model (only Opus was tested, as a Sonnet
  creator could not run). The tool's model names are the chat window's
  (`claude-sonnet-5.5`), not API ids, and **naming one can change the
  provider**: that chat ran on `copilotcli`, which writes no transcript the
  organizer can read, and it waited for the owner's approval before using
  `create_session`. So the director passes no model. Whether the owner can
  switch a created chat's model in its window was not confirmed.
- **0d, waiting: it depends how the chat waits.** A chat that ended its turn
  with a plain-text question was started at once by a queued message, without
  the owner. A chat waiting in the AskUserQuestion tool (or for a tool
  approval) held the queued message as pending; after the owner answered, the
  held message ran.

## As built (2026-12-11)
- **Stopping for the owner (changes 4).** The owner's VS Code shows
  AskUserQuestion without a fill-in box, so the director asks in plain text,
  starting with the header `[<phase> director → owner]`. Because a queued
  message can still start it (0d), the protocol says: a message that arrives
  while waiting is noted, not acted on. The organizer reads the header and
  shows "waits for you", and warns when a message reached a waiting chat. VS
  Code itself shows such a chat as idle, not as waiting for input.
- **Hooks (8)** go in `.claude/settings.local.json`, not `settings.json`: the
  commands hold this machine's absolute paths. They run the organizer's own
  compiled guard (`src/relay/guard.ts`) and transcript reader, copied with
  the modules they need into `.claude/agent-organizer/lib/`, and act only in
  relay chats: a relay tag in the first message, or a director's check-in. The director and auditor may
  write under `handoff/<phase>/` (charter, handovers, audit reports).
- **No conductor.** The owner removed the Agent SDK conductor and its UI, so
  "point the SDK conductor's role files at the same folder" no longer applies.
- **Starting a director (1, 2).** No `/director` command: the panel's **Copy
  director prompt** copies `templates/director-prompt.md`, which needs no
  fill-in. The director asks which phase to plan, then checks in with the line
  `[<phase> director]` at the start of a reply; the board and the hooks place
  the chat by that line.
- **Review rounds (9)** are counted as the plans and reports each developer
  chat sent the director; the alert fires above twice the charter's rounds (a
  plan and a report may each take that many). The messages carry no
  "approved / changes" marker, so a single plan's rounds are not counted apart.
- **Charter status** is read from its `Status:` line; "approved ..." counts as
  approved. Messages flowing without an approved charter raise an alert.
- **Conflicts at setup** are found by wording in `CLAUDE.md`,
  `CLAUDE.local.md`, `.claude/CLAUDE.md` and the project's memory notes
  ("wait for ... approved", "approval gate", "approval before changes").
  ZombieRTS2's gate (`CLAUDE.md`) and its `approval-before-changes` note match.
