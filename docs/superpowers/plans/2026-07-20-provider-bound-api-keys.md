# Provider-Bound API Keys Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use test-driven-development and implement each task with a red-green-refactor cycle.

**Goal:** Add system-generated client API keys strictly scoped to one provider and optionally one provider-pool account.

**Architecture:** The default auth plugin resolves a key into an internal request access policy. Service routing and provider-pool selection consume that policy and enforce provider/account invariants again after selection. A dedicated file-backed key manager supports authenticated admin CRUD and the Access-page UI.

**Tech Stack:** Node.js ES modules, built-in `crypto`/`fs`, Jest, and the existing vanilla JavaScript management UI.

---

### Task 1: Key store and legacy binding

- Add failing tests for generation, hash-only persistence, CRUD/reset/disable, throttled use tracking, and legacy binding validation.
- Implement the file-backed manager using `withFileLock` and `atomicWriteFile`.
- Add configuration defaults and CLI binding flags.

### Task 2: Authentication and provider policy

- Add failing tests for the four supported key transports and provider conflicts.
- Resolve keys in the default auth plugin and inject `ACCESS_POLICY`.
- Validate explicit path/header routing after authentication and force implicit requests to the bound provider.
- Reject cross-provider custom-model, auto, model-list, and fallback routing.

### Task 3: Account selection and retries

- Add failing provider-pool tests for `requiredUuid` and strict-provider selection.
- Filter selection to the required account and return structured account errors.
- Propagate policy options through service selection and revalidate the final provider/UUID.
- Prevent credential-switch retries for account-bound requests and cross-provider retries for every bound request.

### Task 4: Admin API and Access UI

- Add failing API tests for auth, validation, redaction, CRUD, reset, and options.
- Route authenticated key-management endpoints through the UI manager.
- Add the Access-page list, form, linked provider/account selectors, one-time secret dialog, and confirmation flows.
- Add focused UI tests.

### Task 5: Migration documentation and verification

- Update example configuration and Chinese/English documentation.
- Run focused Jest suites, then `npm test`.
- Verify OpenAI-, Claude-, and Gemini-compatible requests honor the same policy behavior.
