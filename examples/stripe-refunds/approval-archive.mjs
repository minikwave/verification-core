import {digest,replay} from "./approval-policy.mjs";

// The active authority has a separate database. Its initial dump is encrypted
// by the caller. Only the independent backup service retains the change log.
export async function provisionLog(backup){
  await backup.query(`CREATE SCHEMA IF NOT EXISTS vc_quorum;
    CREATE TABLE IF NOT EXISTS vc_quorum.history(
      run text NOT NULL,seq int NOT NULL,previous text NOT NULL,body text NOT NULL,
      digest text NOT NULL, PRIMARY KEY(run,seq), UNIQUE(run,previous),UNIQUE(run,digest));
    CREATE OR REPLACE FUNCTION vc_quorum.deny() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'immutable checkpoint'; END $$;
    DO $$ BEGIN
      IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='vc_quorum.history'::regclass AND tgname='history_immutable') THEN
        CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON vc_quorum.history
          FOR EACH STATEMENT EXECUTE FUNCTION vc_quorum.deny();
      END IF;
    END $$`);
}
export async function createPrimary(client,envelope){
  await client.query("CREATE TABLE authority(envelope text NOT NULL, singleton boolean PRIMARY KEY CHECK(singleton)); CREATE TABLE changes(seq integer PRIMARY KEY,body text NOT NULL)");
  await client.query("INSERT INTO authority VALUES($1,true)",[JSON.stringify(envelope)]);
}

export async function authority({client,backup,run,anchor}){
  const {rows:[row]}=await client.query("SELECT envelope FROM authority");
  const envelope=JSON.parse(row.envelope);
  const base=digest(envelope);
  async function read(point){
    const {rows}=await backup.query("SELECT seq,body,digest FROM vc_quorum.history WHERE run=$1 ORDER BY seq",[run]);
    const local=(await client.query("SELECT seq,body FROM changes ORDER BY seq")).rows;
    if(local.length>rows.length||local.some((r,i)=>r.seq!==i||r.body!==rows[i].body))
      throw Error("Divergent authority");
    const entries=rows.map((r,i)=>{
      const entry=JSON.parse(r.body);
      if(i!==r.seq||r.digest!==digest(entry))throw Error("Corrupt checkpoint");
      return entry;
    });
    const head=rows.at(-1)?.digest??base;
    if(point!==undefined&&head!==point)throw Error("Checkpoint changed");
    const current=replay(envelope,run,anchor,entries,head);
    for(const r of rows.slice(local.length))
      await client.query("INSERT INTO changes VALUES($1,$2) ON CONFLICT DO NOTHING",[r.seq,r.body]);
    return {...current,entries};
  }

  async function append(snapshot,entry){
    const seq=snapshot.entries.length,head=digest(entry);
    replay(envelope,run,anchor,[...snapshot.entries,entry],head);
    const until=entry.kind==="fence"?snapshot.plan.expires:null;
    // Exactly one successor for this sequence and previous digest. Competing
    // withdrawals and dispatches cannot both consume the same head.
    const result=await backup.query(`INSERT INTO vc_quorum.history(run,seq,previous,body,digest)
      SELECT $1,$2,$3,$4,$5
      WHERE ($6::double precision IS NULL OR (clock_timestamp()<to_timestamp($6::double precision/1000)
          AND clock_timestamp()>=to_timestamp($8::double precision/1000)))
        AND ($2::int=0 OR EXISTS(SELECT 1 FROM vc_quorum.history WHERE run=$1 AND seq=$2-1 AND digest=$3))
        AND $3::text=$7::text ON CONFLICT DO NOTHING RETURNING seq`,
      [run,seq,snapshot.head,JSON.stringify(entry),head,until,entry.previous,snapshot.plan.approvedAt]);
    if(result.rowCount!==1)throw Error("Checkpoint changed");
    await client.query("INSERT INTO changes VALUES($1,$2) ON CONFLICT DO NOTHING",[seq,JSON.stringify(entry)]);
    return head;
  }
  async function fence(snapshot,index){
    if(snapshot.states[index]!=="ready")throw Error("Not authorized");
    return append(snapshot,{previous:snapshot.head,kind:"fence",index,at:Date.now(),
      op:snapshot.plan.inputs[index].operationId});
  }
  return {base,read,append,fence};
}
