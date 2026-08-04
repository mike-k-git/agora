## What

<!-- One or two sentences: what does this PR do? -->

## Why

<!-- Why this approach? Note any alternatives you considered and rejected. -->

## How to test
Branch: `feat/whatever-this-is`

```bash
git pull
git checkout feat/whatever-this-is
make re
make test-smoke
```

<!-- Concrete steps to verify the change works as described. -->
1. [specific step]
2. [specific step]

## Checklist
- [ ] Branch is rebased on current `main`
- [ ] `make dev` starts cleanly on a fresh checkout of this branch
- [ ] `make test` passes
- [ ] No console errors in Chrome
- [ ] No commented-out code or debug statements
- [ ] No violations of invariants in RFC.md
- [ ] RFC updated if this changes an invariant or decision
