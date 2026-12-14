import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
const dir=mkdtempSync(join(tmpdir(),"partner-orders-"));
const path=name=>join(dir,name);
const call=(args,expected)=>{
  const r=spawnSync(process.execPath,[fileURLToPath(new URL("./check.mjs",import.meta.url)),...args],{encoding:"utf8"});
  assert.equal(r.status,expected);
  assert.doesNotMatch(r.stdout+r.stderr,/DEMO-991|private-field|0xaaaa/);
};
try {
  const order={orderId:"DEMO-991",intentId:"i",jobId:"j",executionId:"x",receiptId:"r",chainId:"42472",
    txHash:"0x"+"a".repeat(64),amountMinor:"1250",currency:"USD",deliverableSha256:"d".repeat(64)};
  writeFileSync(path("orders.json"),JSON.stringify({schema:"orders/v1",environment:"test",orders:[order]}));
  const read={...order,environment:"test",observedAtMs:Date.now(),references:"PASS"};
  const files=[path("orders.json"),path("reads.json")];
  for (const [record,code] of [[read,0],[{...read,deliverableSha256:null},2],[{...read,receiptId:"foreign"},3]]) {
    writeFileSync(files[1],JSON.stringify({schema:"reads/v1",reads:[record]}));
    call(files,code);
  }
  call([files[0],files[0]],1);
  writeFileSync(files[1],"{private-field");
  call(files,1);
  console.log("ORDER_CLI_PASS 5 redacted checks, synthetic records only");
} finally {rmSync(dir,{recursive:true,force:true})}
