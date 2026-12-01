# ADR 0003: Use Oxlint Type-Aware Linting and Defer `exactOptionalPropertyTypes`

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

`src/web` uses **TypeScript 7.0.2** (the native TypeScript compiler). `typescript-eslint` has compatibility instability with TS 7.0 native project service APIs, while type-aware lint rules (`no-floating-promises`, `no-misused-promises`, `no-explicit-any`) and accessibility rules (`jsx-a11y`) are critical for frontend correctness.

At the same time, we evaluated enabling every strict compiler flag in `tsconfig.*.json` (`isolatedModules`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`).

## Considered Options

1. **Oxlint + `oxlint-tsgolint` (`--deny-warnings`) paired with strict TypeScript flags while deferring `exactOptionalPropertyTypes`.**
2. **ESLint + `typescript-eslint` with full `exactOptionalPropertyTypes` enabled.**
3. **Basic non-type-aware syntax linting only.**

## Decision Outcome

Chosen option: **Option 1** — retain **Oxlint** with **`oxlint-tsgolint`** running `oxlint --type-aware --deny-warnings src tests` (`jsx-a11y` and type-aware correctness rules enabled), enable `isolatedModules`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, and `noUncheckedIndexedAccess` across `tsconfig` projects (`tsc -b`), and defer `exactOptionalPropertyTypes`.

Running `tsc --exactOptionalPropertyTypes -p tsconfig.app.json` surfaced 115 diagnostics from prop forwarding patterns (passing `prop?: T` values typed as `T | undefined` down to component props), which would add noisy explicit `| undefined` annotations across UI wrappers for minimal bug-prevention gain.

### Consequences

- **Pros:** Linting runs in under a second across 200+ files with zero ESLint/TS-native version friction and zero tolerated warnings; array/record indexing is strictly checked via `noUncheckedIndexedAccess` without invasive optional-prop churn.
- **Cons:** Callers distinguishing between an omitted optional property and an explicit `undefined` value are not enforced at the type level by `exactOptionalPropertyTypes`.
