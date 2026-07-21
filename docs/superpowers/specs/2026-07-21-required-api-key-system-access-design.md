# REQUIRED_API_KEY System Access Design

## Summary

`REQUIRED_API_KEY` is the server-level system key. It must authenticate without
`REQUIRED_API_KEY_BINDING` and may route to every registered provider and every
healthy account in those provider pools. Provider-bound managed keys and
`api-potluck` keys retain their existing restrictions.

## Access Policy

Successful `REQUIRED_API_KEY` authentication returns an immutable system policy:

```json
{
  "keyId": "legacy",
  "system": true,
  "unrestricted": true,
  "legacy": true
}
```

The policy keeps the system-key identity available for logging and auditing while
explicitly bypassing Provider and account allowlists.

## Routing Behavior

- An explicitly requested registered Provider is accepted.
- A request without an explicit Provider keeps the configured default Provider.
- Account selection uses the complete healthy pool for the selected Provider.
- Global `providerFallbackChain` and `modelFallbackMapping` remain available.
- Final Provider and UUID selection succeeds without bound-policy rejection.
- Invalid or missing `REQUIRED_API_KEY` values remain unauthorized.

## Compatibility

- `REQUIRED_API_KEY_BINDING` is ignored for system-key authorization and is no
  longer required.
- Existing managed keys in `configs/api_keys.json` remain single-Provider or
  single-account policies.
- Existing `api-potluck` `providerBindings` continue enforcing their ordered
  Provider and UUID restrictions.
- Authentication transports remain unchanged: Bearer, `x-api-key`,
  `x-goog-api-key`, and the `key` query parameter.

## Tests

- The system key authenticates without `REQUIRED_API_KEY_BINDING`.
- Explicit Providers and final selections are accepted by the system policy.
- Selection options contain no Provider order or UUID restriction.
- Managed and Potluck policies retain existing restriction tests.
- A wrong system key still returns no policy.
- Offline regression tests pass before rebuilding the image.

## Deployment

Build a new local image, preserve the previous container under a backup name,
and recreate `aiclient2api-memory-fix1` with the existing ports, mounts,
`host.docker.internal` mapping, root user, and restart policy. Verify `/health`,
system-key authentication behavior, plugin initialization, and dependency TCP
connectivity.
