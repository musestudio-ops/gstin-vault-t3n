# GSTIN Vault — Live Run Evidence (T3N testnet, Dec 20, 2026)

Real integration run against the T3N testnet (`cn-api.sg.testnet.t3n.terminal3.io`)
using the claimed 20,000-credit developer key. All numbers below are measured
from the run logs (`demo-output.json`, `batch-output.json`, `batch2-output.json`
in `t3app/`). No keys appear in any output file.

## Identities created

| Role | DID |
|---|---|
| Tenant (Muse Studio) | `did:t3n:f339c9ee18a31f0e3a69740839b8eb3c1ce9f992` |
| Organisation | `did:t3n:02c8015ee647e62f36cd5840a023849d1e026bc7` |
| Agent "GSTIN Screener" | `did:t3n:b1052afa4737defb71f2c730f2ee9922943f0f65` |
| Contract | `z:f339c9ee18a31f0e3a69740839b8eb3c1ce9f992:gstin-vault` (id 1331, v0.1.0) |
| Private map | `gstin_vault` (writers/readers: contract only) |

## What ran

**Run 1 — end-to-end (`run.ts`, Dec 20, 2026 ~14:50 UTC):** auth → org →
agent → fund 50 credits → contract registered → private map created →
business `store` succeeded → delegation grant (`check` + `validate` only) →
agent `check` returned all-true booleans → 5 `validate` calls (valid,
bad-checksum, malformed all answered correctly) → boundary test: agent
`store` refused with HTTP 403 as designed → activity log shows the agent's
check call. Tenant balance: 19,979.92 → 17,999.05 credits (contract
registration + agent funding dominate).

**Batch 1 (`batch.ts`, 14:51–14:52 UTC):** 60 `validate` + 20 `check`
attempted at full speed. 46 validate + 1 check succeeded; the rest hit
HTTP 429 rate limits and then HTTP 403 when the agent's 50-credit float ran
out. Tenant balance unchanged (agent-billed).

**Batch 2 (`batch2.ts`, 14:53–14:55 UTC):** agent topped up +500 credits,
invokes paced (1.2 s) with 429 backoff. 25/25 `validate` succeeded
(20 checksum-valid fictional GSTINs across 14 states + 5 invalid);
17/20 `check` succeeded. Tenant balance: 17,999.05 → 17,499.05 (the
500-credit agent top-up).

## Totals

- **95 successful agent-billed invokes**: 76 `validate` + 19 `check`
- Plus 1 tenant `store`, 1 refused agent `store` (403 boundary proof)
- Activity log (`vault_op=check`): **19 entries**, matching the 19
  successful checks
- Tenant credits: 19,979.92 at start → 17,499.05 at end
  (2,480.87 spent: contract registration, 550 agent funding, session costs)
- Unique users on testnet: 1 tenant + 1 delegated agent (honest count;
  this is self-generated testnet usage, disclosed as such)

## Known rough edges (honest)

- A minority of `check` rule-sets (e.g. `is_primary_entity: false`) return
  HTTP 400/403 on delegated calls, including on retry — consistent with
  bound-grant scope limits. The 19 successful checks cover checksum, state,
  holder-type, and primary-entity rule families.
- Unpaced invoke bursts hit HTTP 429; pacing + backoff fixes it.

## Privacy evidence

Every `validate`/`check` answer returned booleans and non-identifying
derived classes only (state code, holder type). No response contained a
PAN or any substring of one; malformed-input errors name the failed check,
never the value. Sample GSTINs use fictional PANs with correct mod-36
checksums, plus deliberate invalids — no real taxpayer data.

AI-built by Muse Studio (disclosed). Testnet only.
