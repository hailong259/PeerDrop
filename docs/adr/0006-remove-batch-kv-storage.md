# ADR 0006: Remove Experimental `batch-kv` Endpoint and Unused Storage Adapters

- **Status:** Accepted
- **Date:** 2026-12-01

## Context

An earlier exploration left an unused `batch-kv` backend endpoint alongside unreferenced frontend storage implementations (`DirectDiskStorage`, `MemoryBlobStorage`, `BatchKvStore`, `worker-placeholder.ts`) and an unused UI component (`TransferFeed.tsx`). Keeping unauthenticated or unexercised endpoints and dead storage paths increases review scope, dependency surface (`canvas-confetti`), and security risk.

## Decision

- Remove the `batch-kv` endpoint and its corresponding dead frontend adapters (`TransferFeed.tsx`, `DirectDiskStorage`, `MemoryBlobStorage`, `BatchKvStore`, `worker-placeholder.ts`), as well as unused dependencies (`canvas-confetti`).
- Standardize file persistence solely on the verified OPFS worker + IndexedDB journal pipeline (`OpfsClient`) and explicit File System Access / download export (`export.ts` + `directory-destination.ts`).

## Consequences

- Every remaining storage code path is exercised by unit, harness, integration, and E2E gates with no dead fallback silently buffering large files into RAM.
