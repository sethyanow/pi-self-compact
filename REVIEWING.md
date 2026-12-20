# Reviewer guide

For reviewers and review bots.

## Establish the evidence

Record the requirement, actual merge base and head commits. Read the changed code with its callers, tests, fixtures, configs and docs. Consult `CODING_STANDARDS.md` and applicable agent instructions. If the requirement is missing, say what you could verify.

## Standards

- Check failure paths, external data, resource lifetimes, concurrency, performance and accessibility where the change touches them.
- A smell from the `CODING_STANDARDS.md` list in changed code is a finding. Name it, point to the affected callers and explain what becomes harder to maintain or can go wrong.
- Check that tests exercise the right public boundary with independent expectations. What could break while the existing tests still pass? Ask for a new test only for a break that the existing tests miss, at the lowest boundary that catches it.
- Inspect the running product and its side effects for a visible or runtime claim. A passing unit suite alone does not prove one.
- Report a disabled rule that hides a fault or a passing gate that skipped the claimed behavior. Leave mechanical diagnostics to the tools.

## Spec

Trace each requested behavior to its implementation and evidence. Report omitted cases, partial delivery and additions outside the request. Check changed prose, recipes and captions against the product. Read changed agent instructions in full. Verify before-and-after claims against the recorded commits.

## Findings

Give each finding a file and line, the violated requirement or rule, the consequence and a correction.

- **Must fix** for demonstrated incorrect behavior, unsafe handling, a broken required gate or materially false instructions.
- **Finding** for an evidenced defect that can be deferred under the repo's delivery policy.
- **Nit** for an optional improvement.

State which checks ran and what remains unverified.
