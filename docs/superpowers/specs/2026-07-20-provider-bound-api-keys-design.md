# Provider-Bound API Keys Design

## Goal

Replace the single unrestricted client API key with system-generated keys that are each bound to exactly one concrete provider and, optionally, one provider-pool account UUID.

## Security invariants

- Authentication creates an internal request access policy containing the key id, provider, and optional account UUID.
- Explicit path or `Model-Provider` routing must match the bound provider; mismatches return 403 rather than being rewritten.
- Auto routing, custom model routing, model fallback, provider fallback, and retry selection may never cross the bound provider.
- An account-bound key may only use its configured UUID. If that account is unavailable, disabled, unhealthy, refreshing, unsupported for the model, or at capacity, the request fails rather than switching accounts.
- Only system-generated high-entropy keys are supported by the new key store. Plaintext is returned once at creation/reset and never persisted.

## Storage and compatibility

Keys are stored in `configs/api_keys.json` with an id, display name, SHA-256 hash, masked prefix/suffix, provider, optional account UUID, enabled flag, and timestamps. Writes use the existing file lock and atomic writer. `lastUsedAt` persistence is throttled to once per minute.

The legacy `REQUIRED_API_KEY` remains available only when `REQUIRED_API_KEY_BINDING.provider` names a concrete provider and any configured account UUID belongs to it. Missing or invalid bindings disable the legacy key with a startup warning.

## Management surface

Authenticated admin endpoints list, create, update, reset, and delete keys and provide sanitized provider/account options. The existing Access page adds a key-management panel. Full key material is shown only in the successful create/reset dialog.

## Error model

- 401 `INVALID_API_KEY`: missing, disabled, or unknown client key.
- 403 `PROVIDER_NOT_ALLOWED`: explicit route/header conflicts with the key binding.
- 403 `CROSS_PROVIDER_ROUTING_DENIED`: later routing or fallback attempts to leave the provider boundary.
- 400 `BOUND_ACCOUNT_MODEL_UNSUPPORTED`: the fixed account does not support the requested model.
- 429: fixed account concurrency/queue capacity is exhausted.
- 503 `BOUND_ACCOUNT_UNAVAILABLE`: fixed account is missing or unavailable.

## Testing

Tests cover secret persistence, lifecycle operations, all supported authentication transports, immutable routing boundaries, model lists, account selection, stream/unary retry behavior, admin authorization and redaction, and Access-page interactions.
