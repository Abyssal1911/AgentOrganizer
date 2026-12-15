# Phase <phase> charter

Status: draft
<!-- The director changes this line to "Status: approved by the owner <date>"
only after the owner writes "approved: take over". Nothing runs on its own
before that. Any later change to this file is a stop for the owner. -->

## Goal
<!-- One paragraph: what the phase delivers, in the owner's words. -->
Base commit: <commit the phase starts from; the auditor reads from here>

## Steps
<!-- One line per step, one developer chat each; extras only where needed,
each naming the risk it guards. -->
1. <step code>: <goal>. Done when: <the checks>. Extras: <none | probe: ... | time marks: ... | line estimate: ...>. Stop here: <none | owner check>

Steps per run: 3
<!-- Steps the relay runs (quick steps do not count) before it stops for the
owner; owner checks wait for that stop unless a step marks "stop here". -->

## Who commits
<!-- For example: the developer, one commit per step after its report is
approved, on branch ... -->

## The director decides alone
Technical questions: code structure, tests, pass marks, measurements, line
counts. Approving plans and reports within the limits below.
Quick steps (phase rule 1).
<!-- Add or remove items the owner agreed on. -->

## Stop for the owner
The stop list in the phase rules, plus:
<!-- What "the owner sees or uses" means in this project, with examples; the
scope and plan documents whose change is a stop; phase-specific stops. -->

## Limits
- Review rounds per plan or report: 3
- Cost cap: <none | $...>
- Time cap per step: 3 hours
- Context per chat: the hand-over limit.
<!-- The organizer reads "Steps per run" and both caps from here; they win
over its settings. The time cap counts active time. At either cap the relay
stops until the owner resumes it on the board. Cost cap in dollars ("$50"). -->

## The owner wants to see
- Owner checks: <none | which, after which run>
- The merge: always the owner's.
- Mid-phase audits: <none | after step ...>. The auditor always runs at the
  end, and the director may call it in between when useful.
