# REQUIRED_API_KEY System Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `REQUIRED_API_KEY` an unrestricted server system key that can use every registered provider and healthy account without `REQUIRED_API_KEY_BINDING`.

**Architecture:** Represent the system key with a frozen `{ system: true, unrestricted: true }` access policy. Access-policy helpers recognize this marker and preserve existing global provider routing and account-pool selection, while managed API keys and api-potluck policies continue through their current restrictive paths.

**Tech Stack:** Node.js ES modules, Jest, Docker multi-stage image.

---

### Task 1: Define the system access policy contract

**Files:**
- Modify: `tests/api-key-manager.test.js`
- Modify: `tests/access-policy.test.js`
- Modify: `src/auth/api-key-manager.js`

- [ ] **Step 1: Write failing policy-construction tests**

Assert that a configured `REQUIRED_API_KEY` produces this policy even when no binding exists:

```js
{
    keyId: 'legacy',
    system: true,
    unrestricted: true,
    legacy: true
}
```

- [ ] **Step 2: Run the targeted tests and verify the old binding requirement fails**

Run: `npm test -- --runInBand tests/api-key-manager.test.js tests/access-policy.test.js`

Expected: tests fail because `buildLegacyAccessPolicy()` currently returns `null` without a concrete binding.

- [ ] **Step 3: Replace the legacy binding policy builder**

Change `buildLegacyAccessPolicy(config)` to return the system policy whenever `REQUIRED_API_KEY` is configured. Ignore `REQUIRED_API_KEY_BINDING` for backward-compatible configuration loading.

- [ ] **Step 4: Run the targeted tests**

Run: `npm test -- --runInBand tests/api-key-manager.test.js tests/access-policy.test.js`

Expected: policy-construction tests pass.

### Task 2: Preserve unrestricted routing and account selection

**Files:**
- Modify: `tests/access-policy.test.js`
- Modify: `src/auth/access-policy.js`
- Modify: `src/handlers/request-handler.js`

- [ ] **Step 1: Write failing unrestricted-routing tests**

Verify that an unrestricted policy accepts arbitrary requested providers, accepts every provider/account final selection, and returns account-selection options unchanged.

- [ ] **Step 2: Run the policy tests and verify they fail**

Run: `npm test -- --runInBand tests/access-policy.test.js`

Expected: failure with `INVALID_API_KEY` because the current helper expects a bound provider.

- [ ] **Step 3: Add the unrestricted branches**

In `enforceRequestedProvider`, return the requested provider for unrestricted policies. In `assertAccessPolicySelection`, accept every selection. In `getAccessPolicySelectionOptions`, return the original options so global fallback and the complete healthy account pool remain available.

- [ ] **Step 4: Preserve the configured default provider**

In the request handler, only overwrite `MODEL_PROVIDER` for an unrestricted policy when the request explicitly selected a provider. Otherwise retain the server's configured default provider.

- [ ] **Step 5: Run the policy tests**

Run: `npm test -- --runInBand tests/access-policy.test.js`

Expected: all access-policy tests pass, including existing managed and api-potluck restrictions.

### Task 3: Authenticate and report the system key correctly

**Files:**
- Modify: `src/plugins/default-auth/index.js`
- Modify: `src/services/api-server.js`
- Modify: `src/ui-modules/api-keys-api.js`
- Test: `tests/access-policy.test.js`

- [ ] **Step 1: Remove binding as an authentication prerequisite**

Authenticate the constant-time matching `REQUIRED_API_KEY` whenever it is configured, and attach the frozen system policy.

- [ ] **Step 2: Replace the disabled startup warning**

Log that the plaintext system key is enabled with unrestricted provider/account access. Do not log the key value.

- [ ] **Step 3: Update the management API metadata**

Return `system: true`, `unrestricted: true`, and `bindingValid: true` for the configured system key while retaining deprecated binding fields as informational configuration values.

- [ ] **Step 4: Run targeted and regression tests**

Run: `npm test -- --runInBand tests/api-key-manager.test.js tests/access-policy.test.js tests/provider-bound-selection.test.js tests/api-potluck-routing.test.js tests/credential-switch-policy.test.js`

Expected: all tests pass.

### Task 4: Build and deploy the replacement image

**Files:**
- Verify: `Dockerfile`

- [ ] **Step 1: Run the offline test suite and syntax checks**

Run all local tests except the external integration suite that requires live credentials. Confirm `git diff --check` succeeds.

- [ ] **Step 2: Build a versioned image**

Run: `docker build -t aiclient2api-memory:local-system-key-20260721 .`

Expected: Docker build completes and the image contains the updated source.

- [ ] **Step 3: Preserve the current container**

Stop `aiclient2api-memory-fix1` and rename it to `aiclient2api-memory-fix1-backup-before-system-key`. Do not delete the container or mounted data.

- [ ] **Step 4: Start the replacement with identical mounts and ports**

Run the new image as `aiclient2api-memory-fix1`, retaining restart policy, root user, host gateway, ports, and the `E:\aiclient2api\configs` and `E:\aiclient2api\plugins` mounts.

- [ ] **Step 5: Verify service health and startup logs**

Confirm `http://localhost:3000/api/health` returns 200, the expected plugins initialize, and the old binding-disabled warning is absent.

