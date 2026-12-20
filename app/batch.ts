// GSTIN Vault — traction batch (T3N testnet).
// Runs 80 agent-billed calls (60 validate + 20 check) across format-valid
// sample GSTINs (fictional PANs, correct mod-36 checksums) and deliberately
// invalid ones, then prints balances + activity log as traction evidence.
// AI-built by Muse Studio (disclosed). Testnet only.

import {
  T3nClient, setEnvironment, getNodeUrl, loadWasmComponent,
  resolveTrustAnchor, eth_get_address, metamask_sign, createEthAuthInput,
  getContractVersion, invoke, formatTokens,
} from "@terminal3/t3n-sdk";
import { readFile, writeFile } from "fs/promises";

const VALID = [
  "27AAPFU0939F1ZV","29AAKCS1234P1ZT","06AAJCM5678K1ZU","19AAECB9012D1ZY",
  "33AAKFG3456H1ZF","07AAICR7890N1ZG","24AAOCS2345M1ZZ","09AAKFD6789B1Z3",
  "36AAKCP1234E1ZO","32AAJCM9876L1ZP","08AAICR5432Q1ZQ","23AAOCS8765T1Z3",
  "27AAKCS1111A1Z0","29AAJCM2222B1ZV","06AAECB3333C1ZB","19AAKFG4444D1ZF",
  "33AAICR5555E1ZE","07AAOCS6666F1ZU","24AAKFD7777G1Z3","09AAKCP8888H1ZH",
];
const INVALID = [
  "27AAPFU0939F1Z0", // wrong checksum
  "29AAKCS1234P1Z9", // wrong checksum
  "12345",           // too short
  "27AAPFU0939F1ZVV",// too long
  "99AAPFU0939F1ZV", // bad state code
  "27AAPFU0939F1Z!", // bad char
  "ABCDEFGHIJKLMNO", // garbage
  "",                // empty
];

setEnvironment("testnet");
const T3N_API_KEY = process.env.T3N_API_KEY;
if (!T3N_API_KEY) throw new Error("T3N_API_KEY env required");

const state = JSON.parse(await readFile("state.json", "utf8"));
const agentApiKey = (await readFile("agent-key.txt", "utf8")).trim();

const wasmComponent = await loadWasmComponent();
const address = eth_get_address(T3N_API_KEY);
const t3n = new T3nClient({
  trustAnchor: await resolveTrustAnchor("testnet"),
  wasmComponent,
  handlers: { EthSign: metamask_sign(address, undefined, T3N_API_KEY) },
});
await t3n.handshake();
const tenantDid = (await t3n.authenticate(createEthAuthInput(address))).value;
const contractName = `z:${tenantDid.slice("did:t3n:".length)}:gstin-vault`;
const contractVersion = await getContractVersion(getNodeUrl(), contractName);

const before = formatTokens((await t3n.getBalance()).available);
console.log("Tenant:", tenantDid);
console.log("Contract:", contractName, "v" + contractVersion);
console.log("Balance before batch:", before, "credits");

const startedAt = new Date().toISOString();
let ok = 0, failed = 0;
const results: any[] = [];

// 60 validate: each valid GSTIN x2 + each invalid x2 + 4 extra valid = 60
const validateQueue = [...VALID, ...VALID, ...INVALID, ...INVALID, ...VALID.slice(0, 4)];
for (const g of validateQueue) {
  try {
    const r: any = await invoke({
      baseUrl: getNodeUrl(), apiKey: agentApiKey,
      request: { contract_id: contractName, contract_version: contractVersion, function_name: "validate", pii_did: tenantDid, input: { gstin: g } },
    });
    ok++; results.push({ fn: "validate", gstin: g, result: r.result ?? r });
  } catch (e: any) { failed++; results.push({ fn: "validate", gstin: g, error: String(e.message).slice(0, 200) }); }
}
console.log(`validate done: ${ok} ok, ${failed} failed`);

// 20 check: varied rule sets against the stored GSTIN (27AAPFU0939F1ZV)
const ruleSets = [
  { checksum_valid: true },
  { state_in: ["27"] },
  { state_in: ["29", "06"] },
  { pan_holder_type_in: ["firm"] },
  { pan_holder_type_in: ["company"] },
  { is_primary_entity: true },
  { checksum_valid: true, state_in: ["27", "29", "06", "19"] },
  { checksum_valid: true, pan_holder_type_in: ["firm", "company", "huf"] },
  { state_in: ["33"] },
  { is_primary_entity: false },
];
let checkOk = 0, checkFailed = 0;
for (let i = 0; i < 20; i++) {
  const rules = ruleSets[i % ruleSets.length];
  try {
    const r: any = await invoke({
      baseUrl: getNodeUrl(), apiKey: agentApiKey,
      request: { contract_id: contractName, contract_version: contractVersion, function_name: "check", pii_did: tenantDid, input: { rules } },
    });
    checkOk++; results.push({ fn: "check", rules, result: r.answers ?? r });
  } catch (e: any) { checkFailed++; results.push({ fn: "check", rules, error: String(e.message).slice(0, 200) }); }
}
console.log(`check done: ${checkOk} ok, ${checkFailed} failed`);

const after = formatTokens((await t3n.getBalance()).available);
console.log("Balance after batch:", after, "credits");

const page = await t3n.getActivityLog({ limit: 50, custom: { vault_op: "check" } });
console.log(`Activity log (vault_op=check): ${page.entries.length} entries`);
for (const e of page.entries.slice(0, 10)) console.log("log:", e.caller_type, e.actor, "for", e.on_behalf_of, e.function, e.outcome, JSON.stringify(e.custom));

await writeFile("batch-output.json", JSON.stringify({
  tenantDid, orgDid: state.orgDid, agentDid: state.agentDid, contractName, contractId: state.contractId,
  startedAt, finishedAt: new Date().toISOString(),
  balanceBefore: before, balanceAfter: after,
  validate: { attempted: validateQueue.length, ok, failed },
  check: { attempted: 20, ok: checkOk, failed: checkFailed },
  activityLogCheckEntries: page.entries.length,
  results,
}, null, 2));
console.log("DONE — batch-output.json written");
