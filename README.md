# Agent Organizer

A VS Code panel for running a project with three kinds of Claude agents: a
director, a developer and an auditor. They are ordinary VS Code chats that
message each other (the phase relay); the panel shows every chat grouped by
phase with its size, cost and status, keeps a copy of every message between
them, and tells you when a chat needs you.

## Install

```
npm install
npm test
npm run package
code --install-extension agent-organizer-<version>.vsix
```

Then reload VS Code and open the Agent Organizer icon in the activity bar.

## Choosing projects

Projects are hidden until you list them: Settings, Agent Organizer, **Project
Folders**, one folder path per item (or **Add project folders** on the empty
panel). The project list at the top of the panel holds those folders; the
selected one is the panel's title, with its cost at Anthropic list prices.

## The board

Under the title: the size legend, **Copy director prompt** and **Set up phase
relay**, then the running list, then the status strip, then the phases.

The **running list** shows each background test or build a relay chat started, with
its expected finish: the minutes its description names ("Suite, ~10 min"),
else the usual time of that command's last runs, else 10 minutes; and each
pending timer wake-up. Past its expected finish by half again, or stopped
because VS Code released the chat, a row turns red with **Open chat** and
**Copy wake prompt**.

The **status strip** shows every chat active in the last 24 hours, most urgent
first; click one to open it:
- **Waiting for you** (red, pulsing): the chat asked you a question.
- **Needs hand-over** (orange): past the size limit.
- **Working** (blue): mid-turn.
- **Stalled?** (yellow): mid-turn with nothing new for 10 minutes, a long
  command or a tool waiting for your approval in the chat.
- **Idle** (grey): turn finished.

The arrow left of a group folds it to one row. Hover a chat and click its x to
remove it from the strip (a dead chat that needs a hand-over, say); its card
stays on the board, and it comes back when the chat does something new.

Each phase shows its director, developer and auditor chats side by side. Bars
show each chat's size: green, amber from 150k tokens, red from 250k (Settings,
Agent Organizer). A green countdown shows how long the chat's prompt cache
stays warm after its last model call; then "cache cold", and the next message
re-writes the whole chat to the cache. Each card shows lines added and removed
in the project by that chat's edit tools (not shell commands). A chat past
the limit gets **Copy hand-over prompt**: paste it into the chat, and it hands
over to a fresh chat. Costs are estimates at Anthropic list prices, not what
GitHub bills.

Roles and phases come from tags: a chat's first message (`[Z2 developer]`), or
a director's check-in line at the start of a reply (`[Z2 director]`). Any
phase name works, and a leading "Phase" is dropped. **Edit** corrects a chat.

The arrow left of a phase's name folds it to its name, steps, chat count, cost
and the role headings with their lines changed. Hover an unsorted chat and
click its pin to keep it at the top of the unsorted chats, oldest pin first;
click the pin again to unpin it. Folds, removals and pins are kept per project,
also across restarts.

## Notifications

The organizer reads the listed projects in the background, also with the
panel closed. When a chat waits for you, a relay chat passes the size limit,
a developer's or auditor's last reply ran on another model than its phase's
director, or a message
reaches a chat that was waiting for you, a pop-up says so and the status bar
shows the count; click it to open the panel.

## Phase relay

The chats are billed to your GitHub plan, and run only while VS Code is open.

1. **Set up phase relay** copies into the project:
   - `.claude/agent-organizer/`: the phase rules, the relay protocol, the
     director, developer and auditor role texts, and the charter template.
     Edit them to suit the project; the setup asks before replacing your edits.
   - Two hooks in `.claude/settings.local.json`, shown to you before they are
     installed. In relay chats they block git push, merge, rebase, clean,
     reset --hard and branch deletion, and project edits by the director or
     auditor; and they tell a chat past its hand-over limit to hand over
     (`directorLimitTokens`, 150k; `limitTokens` for developers, 250k;
     `auditorLimitTokens`, 250k), and again at each further 100k. The Stop
     hook keeps a relay chat with a background run or timer pending awake in waits under 5 minutes, so VS Code does not
     release it, and tells it when the run ends: at most twice the run's
     usual time, and an hour. Your other chats are not affected. The hooks
     need Node.js on your PATH.

   It also lists lines in the project's rules and memory notes that make the
   developer wait for your own "approved", without changing them.
2. **Copy director prompt** and paste it into a new chat in the project. The
   director asks which phase to plan (or suggests the next one), checks in
   under it with `[Z2 director]`, plans with you and writes
   `handoff/Z2/charter.md`.
3. When the charter is right, write **approved: take over**. The director then
   creates one developer chat per step, reviews plans and reports, and calls
   the auditor at the end. It stops and asks you, in its chat, about anything
   on the stop list: how the game looks or plays, the charter or plan, failing
   checks, too many review rounds, eye tests and merges.

A relay phase on the board also shows its charter status, which chats talk to
each other, the messages between them (click one to open its copy), and
alerts: a chat waiting for you, a message that reached a chat while it waited,
a chat past the size limit, a step with more plans and reports than the
charter's review rounds allow, and chats messaging without an approved
charter. Every relay message is saved as `handoff/<phase>/NNN-<from>-<to>.md`,
so the auditor reads files rather than chats, and you keep a record.
