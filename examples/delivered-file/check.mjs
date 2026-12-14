// Verify locally held bytes against an independently authenticated acceptance
// record. The caller chooses the path. Nothing in the record selects a file.
import { createHash } from "node:crypto";
import { lstat, open, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { verifyOutcome } from "@minikwave/verification-core";

const nonempty = s => typeof s === "string" && s.length > 0 && s.trim() === s;
function unchanged(a,b,crossSource=false) {
  // Windows Node 22 may return dev=0 for a path and the actual volume ID
  // for its open handle. Still compare both path stats and both handle stats.
  const sameDevice=a.dev===b.dev || (crossSource && process.platform==="win32" && a.dev===0n && b.ino!==0n);
  return sameDevice && ["ino","size","mtimeNs","ctimeNs"].every(k=>a[k]===b[k]);
}

async function inspect(path) {
  let handle;
  try {
    const first = await lstat(path,{bigint:true});
    if (!first.isFile()) return { regular:false };
    handle = await open(path,"r");
    const start = await handle.stat({bigint:true});
    if (!start.isFile() || !unchanged(first,start,true)) return { stable:false };
    const hash = createHash("sha256");
    let bytes = 0n;
    for await (const chunk of handle.createReadStream({autoClose:false})) {
      bytes += BigInt(chunk.length);
      hash.update(chunk);
    }
    const end = await handle.stat({bigint:true});
    const last = await lstat(path,{bigint:true});
    if (!unchanged(start,end) || !last.isFile() || !unchanged(first,last) || !unchanged(last,end,true) || bytes!==end.size) return {stable:false};
    return { regular:true,stable:true,bytes,sha256:hash.digest("hex") };
  } catch {
    return {};
  } finally {
    await handle?.close();
  }
}

export async function reviewFile({file,requestId,acceptance}={}) {
  const a=acceptance;
  const valid=a!=null && typeof a==="object" && !Array.isArray(a);
  const observed=await inspect(file);
  const hex=typeof a?.sha256==="string" && /^[0-9a-f]{64}$/.test(a.sha256);
  const checks={
    record:a==null?null:valid,
    request: !nonempty(requestId) ? false : a?.requestId==null?null:requestId===a.requestId,
    regularFile:observed.regular??null,
    stableRead:observed.stable??null,
    nonempty:observed.bytes==null?null:observed.bytes>0n,
    digest:a?.sha256==null?null:!hex?false:observed.sha256==null?null:a.sha256===observed.sha256,
    size:a?.bytes===undefined?true:
      !Number.isSafeInteger(a.bytes) || a.bytes<=0?false:observed.bytes==null?null:BigInt(a.bytes)===observed.bytes,
    quality:a?.quality==null || a.quality==="pending"?null:a.quality==="accepted",
  };
  const result=verifyOutcome({
    execution:{status:"succeeded",output:{inspected:true}},
    profile:{id:"example.received-file",version:"1",
      checks:Object.entries(checks).map(([id,value])=>({id,validate:()=>value}))}
  });
  return {status:result.status,issues:result.checks.filter(c=>c.status!=="PASS").map(c=>c.id),
    canCharge:false,canReleaseEscrow:false};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [requestId,record,file]=process.argv.slice(2);
  if (process.argv.length!==5) {
    console.error("Usage: node check.mjs REQUEST_ID RECORD.json LOCAL_FILE");
    process.exitCode=64;
  } else {
    try {
      const acceptance=JSON.parse((await readFile(record,"utf8")).replace(/^\uFEFF/,""));
      const result=await reviewFile({requestId,acceptance,file});
      console.log(JSON.stringify(result));
      process.exitCode={PASS:0,REVIEW:2,BLOCK:3}[result.status];
    } catch {
      console.error("Could not evaluate the acceptance record");
      process.exitCode=64;
    }
  }
}
