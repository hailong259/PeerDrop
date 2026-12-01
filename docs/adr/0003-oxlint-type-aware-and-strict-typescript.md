# ADR 0003: Use Oxlint Type-Aware Linting and Defer `exactOptionalPropertyTypes`

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

`src/web` uses **TypeScript 7.0.2** (the native TypeScript compiler). `typescript-eslint` has compatibility instability with TS 7.0 native project service APIs, while type-aware lint rules (`no-floating-promises`, `no-misused-promises`, `no-explicit-any`) and accessibility rules (`jsx-a11y`) are critical for frontend correctness.

At the same time, we evaluated enabling every strict compiler flag in `tsconfig.*.json` (`isolatedModules`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`).

## Decision

- Retain **Oxlint** with **`oxlint-tsgolint`** and run `oxlint --type-aware --deny-warnings src tests` with `jsx-a11y` and type-aware correctness rules enabled.
- Enable `isolatedModules`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, and `noUncheckedIndexedAccess` across app, worker, and test `tsconfig` projects (`tsc -b`).
- **Defer `exactOptionalPropertyTypes`** for now: running `tsc --exactOptionalPropertyTypes -p tsconfig.app.json` surfaced 115 diagnostics from prop forwarding patterns (passing `prop?: T` values typed as `T | undefined` down to component props), which would add noisy explicit `| undefined` annotations across UI wrappers for minimal bug-prevention gain.

## Consequences

- Linting runs in ~600 ms across ~200 files with zero ESLint/TS-native version friction and zero tolerated warnings.
- Array/record indexing is strictly checked via `noUncheckedIndexedAccess` without introducing invasive optional-prop churn.
