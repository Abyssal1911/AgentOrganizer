# Phase rules

Every chat of a phase works toward the project's goal: the charter
(`handoff/<phase>/charter.md`) says what the phase delivers, each step
prompt when its step is done. These rules serve that goal; on who approves
a plan, they win over the project's `CLAUDE.md`.

1. **Plan before building**; build once the owner approves, or the director
   when the charter is approved. A plan costs minutes to fix, a build hours.
   **A quick step** skips the plan: work already named, one obvious way,
   about 20 lines or fewer (tests included) in at most two files. Its code
   ends in "-quick"; it keeps test first, the report, the commit and the
   clean check. Past that size, or at a choice, stop and plan.

2. **Ask when unclear**: numbered questions, lettered options and a fill-in
   ("c) other: ___"). Answer in words, never a letter alone.

3. **Clean code.** No one-off or dead code; extend before copying. Files
   under about 400 lines, functions under about 50; tunables in data.

4. **Tests guard correctness with hard marks.** Where a step changes code,
   write the test first and see it fail. A mark is a fact that must hold;
   flag one that would hold if the feature did nothing, and never set one
   just above today's number. Times are reported, not marked, unless the
   step asks for 2x headroom: timings vary up to 2x.

5. **Never say something works unless it was run**; a mechanism not
   measured is an "untested guess".

6. **The report**, one page: what was built; each check and its result;
   `git diff --stat`; owner checks by hand; known issues. A line estimate is
   advisory: stop only past +50% of insertions or when the work needs a
   mechanism the plan did not name.

7. **Stop for the owner** (the director decides; others bring these to it):
   a new choice about what the owner sees or uses, or the order of steps;
   a change to the charter or the documents it names; a check failing after
   a measured fix; review rounds past the charter's; a cap reached or a
   hand-over failed; the end of a run (owner checks wait for it unless
   marked "stop here"); doubt.
   Not a reason: timing noise, wording, a helper bug that changes no mark.

8. **The owner keeps git's shared history.** Commit as the charter says,
   after the report is approved. Never push, pull, merge, rebase, reset
   --hard, clean, discard the tree with checkout or restore, or delete a
   branch.

**Waits.** No call waits over 270 s (the cache lasts 5 minutes). Start
tests in the background, naming usual minutes ("Suite, ~10 min"),
then end your turn; never sleep: a hook keeps you awake until they end.
Probes and throwaway copies go in the scratch folder,
`agent-organizer/<project folder>/<phase>/` in the temp folder.
