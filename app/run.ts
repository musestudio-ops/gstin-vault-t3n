// GSTIN Vault on Terminal 3 (T3N testnet) — end-to-end runner.
//
// One run does the whole grant demo:
//   auth -> tenant -> org -> agent -> fund -> register contract -> map
//   -> store (business stores its GSTIN) -> grant agent check+validate
//   -> agent calls check + validate (billed to the agent)
//   -> boundary test (agent store refused) -> activity log + usage
//
// Secrets come from env only: T3N_API_KEY (claim page), and after first
// run ORG_DID / AGENT_DID / AGENT_API_KEY / CONTRACT_ID are written to
// state.json (DIDs + contract id only; the agent key goes to
// agent-key.txt with 0600 perms — never commit either).
//
// AI-built by Muse Studio (disclosed). Testnet only; sample GSTINs are
// public GSTN documentation examples, not real taxpayers.

import {
  T3nClient, TenantClient, setEnvironment, getNodeUrl, loadWasmComponent,
  resolveTrustAnchor, eth_get_address, metamask_sign, createEthAuthInput,
  getContractVersion, fanOutGrant, invoke, toBaseUnits, formatTokens,
  type BoundGrant,
} from "@terminal3/t3n-sdk";
import { readFile, writeFile, chmod } from "fs/promises";
import { existsSync } from "fs";

const TAIL = "gstin-vault";
const MAP_TAIL = "gstin_vault";
const VERSION = "0.1.0";
const WASM_PATH = "../gstin-vault/target/wasm32-wasip2/release/gstin_vault.wasm";
const SAMPLE = "27AAPFU0939F1ZV"; // GSTN documentation example (Maharashtra, firm)
const SAMPLES = [
  "27AAPFU0939F1ZV", // MH firm, valid
  "29ABCDE1234F1Z5", // KA, checksum will be reported as-is
  "06BZAHM6385P6Z2", // HR individual sample shape
  "27AAPFU0939F1Z0", // bad checksum on purpose
  "12345",           // malformed on purpose
];

setEnvironment("testnet");
const T3N_API_KEY = process.env.T3N_API_KEY;
if (!T3N_API_KEY) throw new Error("T3N_API_KEY env required (claim at terminal3.io/claim-page)");

const wasmComponent = await loadWasmComponent();
const address = eth_get_address(T3N_API_KEY);
const t3n = new T3nClient({
  trustAnchor: await resolveTrustAnchor("testnet"),
  wasmComponent,
  handlers: { EthSign: metamask_sign(address, undefined, T3N_API_KEY) },
});
await t3n.handshake();
const did = await t3n.authenticate(createEthAuthInput(address));
const tenantDid = did.value;
console.log("Connected as:", tenantDid);

const tenant = new TenantClient({ t3n, baseUrl: getNodeUrl(), tenantDid });
await tenant.tenant.me();
console.log("TenantClient ready. Balance:", formatTokens((await t3n.getBalance()).available), "credits");

const state: any = existsSync("state.json") ? JSON.parse(await readFile("state.json", "utf8")) : {};
const save = async () => writeFile("state.json", JSON.stringify(state, null, 2));

// --- organisation + agent (once) ---
if (!state.orgDid) {
  const orgs = (await t3n.myOrgs()).map((d: any) => d.value);
  state.orgDid = orgs[0] ?? (await t3n.createOrganisation("Muse Studio")).value;
  console.log("Org:", state.orgDid); await save();
}
if (!state.agentDid) {
  const agent = await t3n.createAgent(state.orgDid, "GSTIN Screener");
  state.agentDid = agent.agentDid.value;
  await writeFile("agent-key.txt", agent.apiKey, { mode: 0o600 });
  await chmod("agent-key.txt", 0o600);
  console.log("Agent:", state.agentDid, "(key saved to agent-key.txt)"); await save();
}
const agentApiKey = (await readFile("agent-key.txt", "utf8")).trim();
if (!state.funded) {
  await t3n.fundAgent(state.agentDid, toBaseUnits(50));
  state.funded = 50; console.log("Funded agent with 50 credits"); await save();
}

// --- register contract + map ---
const tenantId = tenantDid.slice("did:t3n:".length);
const contractName = `z:${tenantId}:${TAIL}`;
if (!state.contractId) {
  const result = await tenant.contracts.register({ tail: TAIL, version: VERSION, wasm: await readFile(WASM_PATH) });
  state.contractId = result.contract_id;
  console.log(`Registered ${contractName} id=${state.contractId}`); await save();
  const acl = { writers: { only: [state.contractId] }, readers: { only: [state.contractId] } };
  try { await tenant.maps.create({ tail: MAP_TAIL, visibility: "private", ...acl }); console.log("Map created"); }
  catch (e: any) { if (!/already.?exists/i.test(String(e.message))) throw e; await tenant.maps.update(MAP_TAIL, acl); console.log("Map ACL updated"); }
}
const contractVersion = await getContractVersion(getNodeUrl(), contractName);
console.log("Contract version:", contractVersion);

// --- business stores its GSTIN (self call) ---
const stored = await t3n.executeAndDecode({ contract_id: contractName, contract_version: contractVersion, function_name: "store", input: { gstin: SAMPLE } });
console.log("store:", JSON.stringify(stored));

// --- grant agent check + validate (never store/forget) ---
await t3n.updateMemberDelegation(fanOutGrant<BoundGrant>(
  { grantee: state.agentDid, contract_id: contractName, scopes: [], allowed_hosts: [] },
  ["check", "validate"],
));
console.log(`granted ${state.agentDid} -> ${contractName}:check,validate`);

// --- agent asks yes/no questions (billed to agent) ---
const check = await invoke({
  baseUrl: getNodeUrl(), apiKey: agentApiKey,
  request: { contract_id: contractName, contract_version: contractVersion, function_name: "check", pii_did: tenantDid,
    input: { rules: { checksum_valid: true, state_in: ["27", "29"], pan_holder_type_in: ["company", "firm"], is_primary_entity: true } } },
});
console.log("check:", JSON.stringify(check));

// --- agent screens GSTINs statelessly (validate) ---
for (const g of SAMPLES) {
  const r = await invoke({
    baseUrl: getNodeUrl(), apiKey: agentApiKey,
    request: { contract_id: contractName, contract_version: contractVersion, function_name: "validate", pii_did: tenantDid, input: { gstin: g } },
  });
  console.log("validate", g, "->", JSON.stringify(r));
}

// --- boundary: agent may not store ---
try {
  await invoke({ baseUrl: getNodeUrl(), apiKey: agentApiKey,
    request: { contract_id: contractName, contract_version: contractVersion, function_name: "store", pii_did: tenantDid, input: { gstin: SAMPLE } } });
  console.log("UNEXPECTED: agent store succeeded");
} catch (e: any) { console.log("agent store refused as expected:", e.message); }

// --- activity log + usage (traction evidence) ---
const page = await t3n.getActivityLog({ limit: 30, custom: { vault_op: "check" } });
for (const e of page.entries) console.log("log:", e.caller_type, e.actor, "for", e.on_behalf_of, e.function, e.outcome, JSON.stringify(e.custom));
console.log("Balance after:", formatTokens((await t3n.getBalance()).available), "credits");
await writeFile("demo-output.json", JSON.stringify({ tenantDid, orgDid: state.orgDid, agentDid: state.agentDid, contractName, contractId: state.contractId, check, ranAt: new Date().toISOString() }, null, 2));
console.log("DONE — demo-output.json written");
