// GSTIN Vault — traction batch 2 (T3N testnet).
// Batch 1 hit agent-credit exhaustion (403) + rate limits (429). This run
// tops up the agent, paces invokes, and retries 429s with backoff.
// AI-built by Muse Studio (disclosed). Testnet only.

import {
  T3nClient, setEnvironment, getNodeUrl, loadWasmComponent,
  resolveTrustAnchor, eth_get_address, metamask_sign, createEthAuthInput,
  getContractVersion, invoke, formatTokens, toBaseUnits,
} from "@terminal3/t3n-sdk";
import { readFile, writeFile } from "fs/promises";

const VALID = [
  "27AAPFU0939F1ZV","29AAKCS1234P1ZT","06AAJCM5678K1ZU","19AAECB9012D1ZY",
  "33AAKFG3456H1ZF","07AAICR7890N1ZG","24AAOCS2345M1ZZ","09AAKFD6789B1Z3",
  "36AAKCP1234E1ZO","32AAJCM9876L1ZP","08AAICR5432Q1ZQ","23AAOCS8765T1Z3",
  "27AAKCS1111A1Z0","29AAJCM2222B1ZV","06AAECB3333C1ZB","19AAKFG4444D1ZF",
  "33AAICR5555E1ZE","07AAOCS6666F1ZU","24AAKFD7777G1Z3","09AAKCP8888H1ZH",
];
const INVALID = ["27AAPFU0939F1Z0","29AAKCS1234P1Z9","12345","99AAPFU0939F1ZV","ABCDEFGHIJKLMNO"];
const RULES = [
  { checksum_valid: true }, { state_in: ["27"] }, { state_in: ["29", "06"] },
  { pan_holder_type_in: ["firm"] }, { pan_holder_type_in: ["company"] },
  { is_primary_entity: true }, { checksum_valid: true, state_in: ["27", "29"] },
  { state_in: ["33"] }, { is_primary_entity: false },
  { checksum_valid: true, pan_holder_type_in: ["firm", "company"] },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
console.log("Tenant balance before:", before, "credits");
await t3n.fundAgent(state.agentDid, toBaseUnits(500));
console.log("Agent topped up by 500 credits");

async function call(fn: string, input: any): Promise<any> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await invoke({
        baseUrl: getNodeUrl(), apiKey: agentApiKey,
        request: { contract_id: contractName, contract_version: contractVersion, function_name: fn, pii_did: tenantDid, input },
      });
    } catch (e: any) {
      if (/429/.test(String(e.message)) && attempt < 3) { await sleep(5000 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

const startedAt = new Date().toISOString();
const results: any[] = [];
let vOk = 0, vFail = 0, cOk = 0, cFail = 0;

for (const g of [...VALID, ...INVALID]) {
  try { const r: any = await call("validate", { gstin: g }); vOk++; results.push({ fn: "validate", gstin: g, result: r.result ?? r }); }
  catch (e: any) { vFail++; results.push({ fn: "validate", gstin: g, error: String(e.message).slice(0, 200) }); }
  await sleep(1200);
}
console.log(`validate: ${vOk} ok, ${vFail} failed`);

for (let i = 0; i < 20; i++) {
  const rules = RULES[i % RULES.length];
  try { const r: any = await call("check", { rules }); cOk++; results.push({ fn: "check", rules, result: r.answers ?? r }); }
  catch (e: any) { cFail++; results.push({ fn: "check", rules, error: String(e.message).slice(0, 200) }); }
  await sleep(1200);
}
console.log(`check: ${cOk} ok, ${cFail} failed`);

const after = formatTokens((await t3n.getBalance()).available);
console.log("Tenant balance after:", after, "credits");
const page = await t3n.getActivityLog({ limit: 50, custom: { vault_op: "check" } });
console.log(`Activity log (vault_op=check): ${page.entries.length} entries`);

await writeFile("batch2-output.json", JSON.stringify({
  tenantDid, orgDid: state.orgDid, agentDid: state.agentDid, contractName, contractId: state.contractId,
  startedAt, finishedAt: new Date().toISOString(), agentTopUp: 500,
  tenantBalanceBefore: before, tenantBalanceAfter: after,
  validate: { attempted: VALID.length + INVALID.length, ok: vOk, failed: vFail },
  check: { attempted: 20, ok: cOk, failed: cFail },
  activityLogCheckEntries: page.entries.length, results,
}, null, 2));
console.log("DONE — batch2-output.json written");
