# The relay protocol

**The header**, the first line of every message:
`[<phase> <from> → <to>] reply-to: <your chat link>`. The chat doing a step
carries its step code after its role, an auditor its number:
`[Z2 director → developer Z2a] reply-to: ...`,
`[Z2 developer Z2a → director] reply-to: agent-host-session://ahp-session/1f0c...`.
A quick step's code ends in "-quick" (`Z2c-quick`). Get your link once with
`get_current_session`. Keep the header exact: the organizer files every
message by it.

**A plan or a report** starts, on the line after the header, with the word
"Plan" or "Report" ("Plan for Z2a", "Report, round 2"); no other message
starts so.

**Send** with `send_message`, `session` the other chat's link,
`delivery: "queue"`; never `steer`, which is the owner's. **Then end your
turn**: the reply arrives as your next message. A message that needs no
answer (a closing approval, a holding reply) ends with the line
`(no reply needed)`; any other one waits for its answer.

**Who talks to whom.** The director creates the step and audit chats and
talks to all of them; a developer or auditor only to its director.
Create independent chats (`relationship: "independent"`); sub-chats work
but are not preferred.

**Asking the owner.** The director writes in its own chat: first the line
`[<phase> director → owner]`, then numbered questions, then ends its turn
and sends nothing else. A chat message that starts a turn meanwhile gets a
one-line holding reply and `(no reply needed)`; act on it once the owner
has answered.

**Handing over.** When a hook tells you your chat is past the hand-over
limit, hand over as its notice says: a note under `handoff/<phase>/`, your
successor, the new link to every chat you talk to, then end your turn.
