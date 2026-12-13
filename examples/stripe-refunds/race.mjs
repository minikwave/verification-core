import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const order = { orderId:"invoice", transactionId:"synthetic", currency:"USD", paidMinor:"1000" };
const input = { operationId:"refund", adjustmentId:"adjust", action:"refund", amountMinor:"300",
  receipt: { ...order, adjustmentId:"adjust", action:"refund", amountMinor:"300", evidenceId:"evidence" } };
const proof = { ...input.receipt, operationId:"refund", refundId:"r1", status:"succeeded" };
const failure = { ...proof, status:"failed", failureId:"tx1", reason:"declined" };

if (process.argv[2]==="worker") {
  const watch = openSqliteRefundWatch(process.argv[3]);
  process.on("message", step => {
    if (step==="stop") {
      watch.close();
      process.disconnect();
      return;
    }
    const calls = {
      reserve:()=>watch.reserve(order,input),
      post:()=>watch.observe("refund",0,proof),
      reverse:()=>watch.observe("refund",1,failure),
      own:()=>watch.claim("refund","agent-"+process.pid),
    };
    process.send(calls[step]());
  });
  process.send("ready");
} else {
  const root = mkdtempSync(join(tmpdir(),"watch-race-"));
  const file = join(root,"watch.sqlite");
  const workers = [];
  const closed = [];
  try {
    function wait(child) {
      return new Promise((resolve,reject) => {
        const timeout = setTimeout(()=>reject(Error("worker timeout")),20000);
        child.once("message",x=>{clearTimeout(timeout); resolve(x);});
      });
    }
    const ready=[];
    for(let i=0;i<8;i++){
      const child=fork(new URL(import.meta.url),["worker",file],{execArgv:["--disable-warning=ExperimentalWarning"]});
      workers.push(child);
      ready.push(wait(child));
      closed.push(once(child,"exit"));
    }
    await Promise.all(ready);
    for (const [step,winner,rest] of [["reserve","reserved","retry"],["post","succeeded","stale"],
        ["reverse","failed","stale"],["own",true,false]]) {
      const results = await Promise.all(workers.map(child=>{
        const next=wait(child);
        child.send(step);
        return next;
      }));
      assert.equal(results.filter(x=>x===winner).length,1);
      assert.equal(results.filter(x=>x===rest).length,7);
    }
    workers.forEach(child=>child.send("stop"));
    assert.ok((await Promise.all(closed)).every(([code])=>code===0));
    const final = openSqliteRefundWatch(file);
    try {
      assert.deepEqual(final.entries().map(x=>x.minor),["300","-300"]);
      assert.equal(final.sweep().length,1);
      assert.ok(final.sweep()[0].owner);
      assert.equal(final.jobs()[0].status,"failed");
      assert.equal(final.reserve(order,input),"retry");
      assert.equal(final.history().filter(x=>x.event==="claimed").length,1);
    } finally { final.close(); }
    console.log("WATCH_RACE_PASS 8 processes, 1 reservation, 1 posting, 1 reversal, 1 assigned case");
  } finally {
    for (const child of workers) if (child.exitCode===null) child.kill();
    await Promise.allSettled(closed);
    rmSync(root,{recursive:true,force:true});
  }
}
