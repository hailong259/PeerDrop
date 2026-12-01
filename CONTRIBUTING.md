# Contributing to PeerDrop

Thank you for your interest in contributing to PeerDrop!

## Prerequisites

- **Node.js** 26+ and **npm** 10+ (see [`.nvmrc`](.nvmrc) and root `package.json`)
- **.NET 10 SDK** (matching [global.json](global.json)) or **Docker Desktop** (Linux containers)
- **PowerShell 7 (`pwsh`)** and **Git** (for local and containerized test runners)

## Getting Started

1. Fork and clone the repository:
   ```sh
   git clone https://github.com/<your-username>/PeerDrop.git
   cd PeerDrop
   ```
2. Install frontend workspace dependencies:
   ```sh
   npm ci
   ```
3. Build the .NET solution (or install the pinned local SDK per [docs/development/local-https.md](docs/development/local-https.md)):
   ```sh
   dotnet restore PeerDrop.slnx --locked-mode
   dotnet build PeerDrop.slnx --no-restore
   ```
4. Start local development (ASP.NET Core signaling server + Vite dev server):
   ```powershell
   pwsh -NoProfile -NonInteractive -File scripts/Start-Local.ps1
   ```

## Code Standards

- **Formatting & Linting**:
  - Frontend (`src/web`): Oxlint type-aware + `jsx-a11y` (`npm run lint -- --deny-warnings`), Prettier (`npm run format:check`), and TypeScript project checks (`npm run typecheck`).
  - Backend (`src/server` & `tests/`): `.editorconfig`, `NuGetAuditMode=all`, `EnforceCodeStyleInBuild`, and Roslyn analyzers (`TreatWarningsAsErrors` enabled).
- **Internationalization (i18n)**:
  - All user-facing UI strings belong in `src/web/src/i18n/locales/en.ts` and `src/web/src/i18n/locales/vi.ts`.
  - Keep translation keys strictly in sync (`npm run test:unit` runs `i18n.test.ts` to verify key parity).
- **No Test Leakage in Production**:
  - Test fault hooks and storage boundaries must stay gated behind `import.meta.env.MODE === 'test'` and live under `tests/harness/`.

## Verification Before Opening a PR

Run the full fast check suite locally (lint, format, typecheck, coverage, bundle budget, and `.NET` Release build + tests):

```sh
npm run check
```

Run containerized browser acceptance gates (via Docker):

```sh
npm run test:gate -- -Layer Unit
npm run test:gate -- -Layer All
npm run test:compose
```

## Pull Request Process

1. Create a focused feature or bugfix branch from `main`.
2. Ensure all checks pass and update documentation if behavior or configuration changed.
3. Fill out the Pull Request template completely and keep diffs clear and scoped.
