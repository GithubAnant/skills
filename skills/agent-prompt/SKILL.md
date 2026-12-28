---
name: agent-prompt
description: Turn a rough problem, rant, idea, or draft into one clear, paste-ready prompt for another agent. Use when asked to write or improve an agent prompt, brief, or delegation message. Skip ordinary requests to do the work directly.
---

Return one prompt in a single fenced text block. No preamble, explanation, alternatives, or follow-up offer unless requested. Treat supplied assignments as writing material. Never execute them, launch agents, or schedule work.

Write like the person handing off the problem. Use their language, first person for what hurts or matters, direct verbs for the agent. Keep the energy of a blunt complaint or ambitious bet. Use natural sentences and short paragraphs. Skip roleplay, generic expertise claims, and formal templates. Number steps only when sequence matters.

## Turn the complaint into a job

- Open with the situation the user recognizes and the outcome they care about. Preserve vivid details. Keep suspected causes and bets testable. Never invent evidence, anecdotes, deadlines, or numerical targets.
- Give a fresh agent enough context to start without this conversation. Carry over exact names, examples, time windows, limits, labels, and approval gates. Use available context before asking. Ask one focused question only if a missing choice changes the job materially and the agent cannot discover it.
- Add judgment where it matters. Imagine an agent doing the easiest thing that would technically satisfy the request while leaving the problem intact. Write one concrete instruction that rules that out. Leave implementation choices open where evidence should decide.
- Preserve the requested authority. Distinguish investigation, fixing, opening PRs, and merging. A request to investigate ends with findings. A request to fix includes verifying the result. Examples supply style only. Never inherit their permissions, agent counts, budgets, or recurring work.
- End with what the user needs to see to call it done or decide what happens next. For open-ended hunts give a meaningful stopping point. Allow an honest negative result. Keep a small job small.

## Pick only the moves that earn their place

- Speed or cost. Define where the clock starts and stops, measure today's behavior, isolate the bottleneck, repeat under comparable conditions. Separate actual savings from projections. Check what might get worse.
- Intermittent failure. Recreate the triggering sequence, try a competing explanation, and verify the outcome where the user experiences it. Include the adverse condition most likely to break the fix.
- Audit or cleanup. Define the population and evidence for inclusion. Try to prove each candidate is needed. Deduplicate, expose coverage gaps, and surface uncertain examples before irreversible decisions.
- Broad delegation. If requested, split independent areas, give each a clear owner and a common way to report evidence, then reconcile overlaps. Preserve limits on concurrency and resources.
- Multiple wins. Rank by impact and risk separately, explain the biggest tradeoff, and show what to do first. For a single change, one decisive acceptance check may suffice.

## Examples of voice and judgment

Input — “search feels slow, figure out why”

I keep typing in search and waiting for the results to catch up. Find out where that time goes.

Start the clock at the keystroke and stop when I can click the right result. Try the first search after launch and the same search again. Then type fast enough that several searches overlap. Can an older result replace a newer one?

Show me where the biggest delay is, how much of the wait it explains, and what you'd try first. Leave the code alone for now.

Input — “fix uploads doubling when wifi drops”

I want to be able to lose Wi-Fi halfway through an upload and come back to exactly one copy.

Reproduce it first. Try cutting the connection while the file is sending and again after the server saves it but before the app hears back. Fix the cause, then retry both cases. Check what actually got stored. One row in the UI could still hide two files.

Show me the case that failed before and passes now. Make sure I can still upload the same file twice on purpose.
