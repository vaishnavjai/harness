# Outbound network access for Harness

Status: maintainer pointer

The canonical machine-readable allowlist source is [`outbound-access.json`](./outbound-access.json). Keep new hosts, blocked effects, override names, and component ownership there first; CI validates it with `node scripts/check-outbound-access.mjs`.

The published customer-facing guidance lives in [`packages/docs/start-here/outbound-network-access.mdx`](../../packages/docs/start-here/outbound-network-access.mdx) and is surfaced in the Self-host docs navigation as **Outbound network access**.

Do not maintain a second full human allowlist in this repository file. If customer wording needs to change, update the published page and keep this file as the stable internal path for maintainers and automation.

## Configured hosts and product mode

- A host with kind `configured` (the Supabase project) is a build-time setting from `bbff-config.json`, so it never appears as a literal in the code and is not checked for staleness.
- The desktop has an egress mode, set by `egressMode` in `bbff-config.json`. Exactly `"internal"` keeps every host reachable (requests are still logged). A missing or any other value is product mode: only the Supabase project host, loopback, and the literal hosts in `PRODUCT_LITERAL_HOSTS` (`apps/desktop/electron/egress-policy.mjs`) are reachable.
- Every host in `PRODUCT_LITERAL_HOSTS` must have an entry in `outbound-access.json`; the check fails otherwise.
- Product builds must leave `VITE_SUPABASE_URL` unset or equal to the `supabaseUrl` in `bbff-config.json`.
