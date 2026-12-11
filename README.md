# Agent Organizer

A VS Code panel for running a project with three kinds of Claude agents: a
director, a developer and an auditor. It shows every chat grouped by phase
with its token use, and runs phases through a conductor that passes messages
between the agents, with the owner approving each one.

## Install

```
npm install
npm test
npm run package
code --install-extension agent-organizer-<version>.vsix
```

Then reload VS Code and open the Agent Organizer icon in the activity bar.

## The board

Every Claude chat of the selected project, grouped by phase, with director,
developer and auditor side by side. Bars show each chat's current size: green,
amber from 150k tokens, red from 250k (Settings, Agent Organizer). A green
countdown shows how long the chat's prompt cache stays warm after its last
model call; then it turns into "cache cold", and the next message re-writes
the whole chat to the cache. Each card shows lines added and removed in the
project by that chat's edit tools (not shell commands). Costs are estimates at
Anthropic list prices.

Roles and phases come from each chat's first message; **Edit** corrects them.
Start a prompt with a tag such as `[Z2 developer]` to place it exactly.

## Phase runs

1. Run **Agent Organizer: Set Anthropic API Key** (stored in VS Code's secret
   storage). Conductor sessions bill this key, never another login.
2. Under **Start a phase run**, give the phase a name and a brief for the
   director. The first start installs the Claude Agent SDK (about 300 MB, once).
3. The director writes the first step prompt. Every message then waits in the
   panel: send it as is, edit it, send a note back to its sender, or stop.
   Questions for you and eye tests arrive the same way.
4. Every message is saved under `handoff/<phase>/` in the project; **Open full
   reply** opens it in the editor. `handoff/roles/<role>.md` holds your notes
   for each role, added to every new session of it.

A run stops by itself at its budget (`phaseBudgetUsd`) or message limit
(`maxMessagesPerPhase`); raise the setting and press **Resume**. Sessions past
`limitTokens` hand over to a fresh session automatically.

## The run window

**Open run window** on a run (it also opens when a phase starts) shows the
run like a chat: each agent's turn with who sent the message, the model, time
worked, tool calls, files changed (hover the +/- for the list), the message
and the report in brief, and every step. Click an edit to see it in a diff.

At the bottom: the waiting message, and a box to message any agent. While an
agent works, **Stop and send** interrupts it and sends your message instead.
**Add files** adds file paths for the agent to read.

At the top: **Approve every message** or **Only when needed**. In the second
mode agents pass messages on by themselves and the run stops only for your
questions and eye tests, the phase's end, auditor reports, errors and limits
(and each new step, unless you untick that). A model per agent can be picked
too; changing it mid-session re-reads that session at full price once.

The conductor blocks git push, merge, rebase, clean, reset --hard and branch
deletion; only the developer writes in the project; throwaway copies go to a
scratch folder in the system temp directory.
