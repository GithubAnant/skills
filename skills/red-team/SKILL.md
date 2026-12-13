---
name: red-team
description: Run an authorised red-team attack pass on your own codebase. One attacker agent per surface; every finding proved by a failing `attack_*` test (BEFORE), fixed at the shared gate, and proved again (AFTER); then a plain-English walkthrough, owner decisions, a fresh-eyes review and merge. Use when asked to "red team", "attack it", "find security bugs with evidence", or run an attack pass on a surface (server, desktop, CLI, mic/camera, local files, privacy).
---

# Red team

Attack your own product like an outsider, but every claim needs proof. A finding without a failing test is a guess. A fix without the same test passing is a hope.

Scope: only repositories and services you own, with the owner's go-ahead. No attacks on third-party systems, real user data, or production accounts.

## 1. Pick surfaces (4–8)

Pick trust boundaries, not files:

| Surface | What to attack |
|---|---|
| Server / API authz | every route × every credential (none, expired, another user's, wrong plan); write a matrix test |
| Hidden instructions | untrusted text (web pages, mail, files, captured screens) steering an agent into tool calls, sends or rule changes |
| Local files | tampered, corrupt, symlinked or planted settings, plugins and temp files; integrity seals and fail-closed paths |
| Privacy / redaction | secrets and PII that redaction misses; excluded content leaking via titles, exports or listings |
| OS-specific builds | CLI/IPC entry points other programs can call; localised UI labels that slip past safety checks |
| Hardware (mic, camera) | recording with no prompt, consent bypass, tokens that outlive a session |
| Update / install / website | signature checks, downgrade, account and licence endpoints |

## 2. One attacker agent per surface, in parallel

Each attacker gets its own worktree, a branch `test/<surface>-attack` and one PR. Brief it with:

- **Phase 1, find and reproduce.** Each finding gets an `attack_<what>` test that FAILS on main, which proves the exploit. Push it and record the CI run and its failure line as BEFORE. If no test is possible, say "code reading" and quote the exact lines. No theory-only findings.
- **Phase 2, fix.** Make the smallest fix at the shared gate every caller goes through, not just in the path you attacked. The same test must now pass; record that as AFTER. If a finding needs a product decision, mark its test ignored with the reason (`#[ignore = "owner decision: …"]`, `it.skip`) and leave it unfixed.
- **Repo rules.** Follow the repo's CLAUDE.md / AGENTS.md on build limits, CI and attribution. Prefer CI runs as evidence over local claims.

## 3. PR body format

One section per fix:

```
## Fix N: <one-line attack>
**Test:** `attack_…` (path, which CI job runs it)
- **What went wrong:** <plain words: who can do what, through which entry point>
- **Fix:** <where the gate is, what it now does>
- **BEFORE:** fails. CI run <link>, job <id>: "<failure line>"
- **AFTER:** passes. CI run <link> (or "not run yet", say so)
```

End with two sections:

- **Accepted by design:** things that look risky but are intended. Cite the requirement.
- **Needs owner call.**

## 4. Walk the owner through it

- Go one PR at a time, in plain English. Cover what an attacker could do, how likely that is, and what the fix changes for normal users.
- Don't overstate. Check "nothing visible to the user" and "dead code" claims against OS indicators and the call graph before you make them.
- Each item ends with one of four outcomes:
  - fix;
  - accept;
  - **remove the feature instead of hardening it**;
  - close the PR.
- Removing the feature often wins. An unused review window, or a tool the product doesn't need, is attack surface with no upside.
- Record each decision, and add a dated note to the repo's rules file whenever a decision changes product behaviour.

## 5. Fresh-eyes review, then merge

A different agent from the attacker reviews each PR. It looks for:

- **Normal use blocked by mistake.** This is the most common red-team regression. For example:
  - A payment-word list that also blocks an ordinary "due date" field in another language.
  - A CSV row `https://x.com,10:00,a@b.com` masked as a URL password.
  - A CJK consent word that is also a substring of an everyday word.
- **Fail-closed plus persistence.** A value narrowed by a passing failure, such as an unreadable keychain, must not be saved as the user's choice. Use it for that run only.
- **Performance.** Scanners and regexes that re-scan when given repeated hostile input (`eyJ-eyJ-…`). Cap them and add a large-input test.
- **Compile risk when nothing was built.**
  - Unused imports left after removals.
  - Missing match arms.
  - Stale references. Grep every removed name across all platforms and the docs.
- **Pinned counts** (tool catalogues, docs totals) on every platform. Recompute them after each merge.

Merge with merge commits.

- Merge small, independent PRs first.
- Merge PRs that change catalogues, policies or permissions last. Each one merges main first and resolves conflicts keeping both sides' intent.

## 6. Report

For each PR, report:

- what was fixed, with BEFORE/AFTER links;
- what was accepted;
- what was removed by owner decision;
- what is still unverified (for example, "Windows build never compiled");
- the merge SHA.
