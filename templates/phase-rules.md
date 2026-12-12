# Phase rules

These rules hold for every chat in a phase: director, developer and auditor.
Each rule gives its reason, so you can apply it sensibly to cases it does not
name. The project's own `CLAUDE.md` adds its project rules (architecture,
test commands); where the two differ on who approves a plan, this file wins
(rule 1).

1. **Plan before building.** Post a short plan and build only after it is
   approved. Approval comes from the owner, or from the director when the
   phase charter (`handoff/<phase>/charter.md`, marked approved by the owner)
   grants it. Reason: a plan costs minutes to fix, a build hours.
   **A quick step** skips the separate plan: low-effort work the charter, a
   step prompt, a review or an audit already names, with one obvious way to
   do it, about 20 lines or fewer (tests included) in at most two files. The
   director starts one, or approves the developer's short proposal. It still
   takes test first (where it changes code, rule 4), one report, the commit
   and the director's clean check; no audit unless the director asks. Past
   that size, or at a choice, it becomes a normal step: stop and plan. The
   stop list (rule 7) holds.

2. **Ask when something is unclear.** Number the questions; give lettered
   options plus a fill-in ("c) other: ___"). Answer questions in words, never
   letters alone. Reason: in one phase the letters of a single question meant
   different things in the director's and the developer's chats.

3. **Clean code.** No one-off code, no dead code; extend what exists before
   adding a near-copy. Keep files under about 400 lines and functions under
   about 50. Tunables live in data, not in code. Reason: the project is built
   step by step for a long time, and every shortcut is read again later.

4. **Tests guard correctness with hard marks.** Test first, always, where the
   step changes code: write the test, see it fail, then fix. A test passes or
   fails on a fact that must hold (counts, outputs, invariants). Flag a mark
   that would still hold if the feature did nothing, and never set a mark
   just above today's number. Times and single worst cases are reported, not
   marked, unless the step asks for a time mark with 2x headroom. Reason:
   timings vary up to 2x between identical runs; a phase lost hours to tests
   failing on noise.

5. **Never say something works unless it was run.** Say what you ran and
   what it showed. A mechanism you suggest but have not measured is labelled
   "untested guess".

6. **The report** after building, one page at most: what was built; each
   check and its result; the diff line count (`git diff --stat`); what the
   owner should check by hand, if anything; known issues.

7. **Stop for the owner** (the director decides when; the others bring these
   to the director):
   1. A new choice about what the owner sees or uses of the product
      (behaviour, feel, look), or about the order of steps. What the charter
      or the step prompt already decided is built, not stopped for. The
      charter gives the project's own examples. (The owner overruled the
      director on all three such calls in one phase.)
   2. Any change to the charter, or to the scope and plan documents it names.
   3. A correctness check that still fails after the developer's measured fix.
   4. More review rounds on one plan or report than the charter allows.
   5. A cost cap, or a step's time cap, reached (the clock counts active
      time, so it pauses while the step waits for the owner; the organizer
      checks both and stops the relay); a chat that must hand over but cannot.
   6. The end of a run. Owner checks (eye tests, merges, any check by the
      owner's hand) wait for it unless the charter marks one "stop here".
      Merges and pushes are always the owner's.
   7. You are unsure.

   Not a reason to stop: a test-helper bug that changes no mark, timing noise
   within 2x headroom, a small line overrun, wording.

8. **The owner keeps git's shared history.** Commit as the charter's "Who
   commits" says, and only after the report is approved; never push, pull,
   merge, rebase, reset --hard, clean, `checkout -- .`, `restore .` or delete
   a branch. A hook blocks the usual forms. The owner merges with the Agent
   Organizer's Merge button (the director's proposal, a merge commit, only
   on the owner's click, nothing pushed) or by hand.
