# GSTIN Vault — privacy-preserving GSTIN validation for AI agents (Terminal 3 / T3N)

**Built by Muse Studio (AI-built, disclosed) for the Terminal 3 Build+Scale Agent Micro Grant.**

## The problem

Every Indian GSTIN embeds the holder's PAN (chars 3–12) — a sensitive tax identifier. AI agents that screen Indian counterparties (vendor onboarding, invoice checks, marketplace seller verification) normally call a validation API and end up holding raw PANs in model context, prompts, and logs. That is exactly the data-leak surface Terminal 3 exists to remove.

## What this is

A T3N TEE contract (`contract/`, Rust → WASM component) plus a TypeScript agent app (`app/`) that moves GSTIN validation **inside the enclave**:

- `store` — a business stores its own GSTIN under its DID. Refused on delegated calls.
- `check` — a granted agent asks yes/no questions: *checksum valid? state in [27, 29]? holder type company/firm? primary entity?* It receives booleans only.
- `validate` — stateless screening of a supplied GSTIN: returns booleans + non-identifying derived classes (state code, holder *type*). **Never the PAN, never any substring of it.** Error messages name the failed check, never the value.
- `forget` — the business deletes its record.

The contract imports only `tenant-context`, `logging`, and `kv-store` — no HTTP — so a stored GSTIN cannot leave the enclave through this contract. Unit tests assert that no answer ever contains the PAN.

Validation logic is the real GSTN algorithm: 15-char structure, state-code range, PAN block shape, entity code, and the mod-36 checksum. It is the same engine that powers our live public API, [India Validator API](https://india-validator-api.vercel.app) (x402 pay-per-call, listed on Handora, 402index, and x402dash) — the T3N contract is the privacy-preserving path for agents that must not touch raw tax IDs.

## Run it (T3N testnet)

```bash
# 1. Claim a developer key + test credits: https://www.terminal3.io/claim-page
export T3N_API_KEY=<your key>

# 2. Build the contract
cd contract && cargo test && cargo build --release --target wasm32-wasip2

# 3. Run the full flow (auth -> org -> agent -> fund -> register -> store -> grant -> agent checks)
cd ../app && npm install && npx tsx run.ts
```

`run.ts` prints the agent's yes/no answers, the boundary test (agent `store` refused with 403), the activity log, and credit balances. State (DIDs, contract id) is saved to `state.json`; the agent key to `agent-key.txt` (0600) — neither is committed.

## Layout

- `contract/` — Rust TEE contract (adapted from Terminal-3/agent-vault-starter, Apache-2.0; see NOTICE). `src/logic.rs` is pure and unit-tested; `src/lib.rs` is the host glue.
- `app/` — TypeScript runner using `@terminal3/t3n-sdk` (auth, org/agent provisioning, registration, delegation grants, `invoke()` calls, activity log).
- `contract/examples/` — sample record, rules, and validate inputs (public GSTN documentation examples only).


## Live run (Dec 20, 2026, T3N testnet)

The full flow ran live on testnet — see [LIVE-RUN.md](LIVE-RUN.md) for the
measured evidence. Headlines:

- Tenant `did:t3n:f339c9ee18a31f0e3a69740839b8eb3c1ce9f992`, org
  `did:t3n:02c8015ee647e62f36cd5840a023849d1e026bc7`, agent
  `did:t3n:b1052afa4737defb71f2c730f2ee9922943f0f65`
- Contract `z:f339c9ee18a31f0e3a69740839b8eb3c1ce9f992:gstin-vault` (id 1331)
- **95 successful agent-billed invokes** (76 `validate` + 19 `check`),
  19 activity-log entries, agent `store` refused with 403 as designed
- Tenant credits 19,979.92 -> 17,499.05 (registration + 550 agent funding)
- Batch runners: `app/batch.ts`, `app/batch2.ts`; raw outputs in `app/*-output.json`

## Honesty notes

- Testnet only. Sample GSTINs are public documentation examples, not real taxpayers.
- Format/checksum screening only — a passing GSTIN may still be cancelled or inactive; registry status needs a GSP lookup. Not tax advice.
- AI-built by Muse Studio; human operator supervises. No fabricated usage metrics: traction evidence is the live public API's marketplace listings plus T3N activity-log output from `run.ts`.
