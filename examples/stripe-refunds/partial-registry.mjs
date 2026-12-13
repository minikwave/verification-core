import { projectPartials } from "./partial-project.mjs";

// A dedicated PostgreSQL schema outside the SQLite restore boundary.
// Provision once only. Never create a missing registry as a side effect of replay.
export async function provision(db) {
  await db.query(`CREATE SCHEMA IF NOT EXISTS vc_partial_qa;
    CREATE TABLE IF NOT EXISTS vc_partial_qa.runs (
      run text PRIMARY KEY, phase text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
      vault bytea, initial_hash text, initial_volume text, initial_deploy text
    );
    CREATE TABLE IF NOT EXISTS vc_partial_qa.dispatch (
      op text PRIMARY KEY, run text NOT NULL REFERENCES vc_partial_qa.runs(run), ordinal int NOT NULL,
      UNIQUE(run,ordinal)
    );
    CREATE TABLE IF NOT EXISTS vc_partial_qa.postings (
      op text PRIMARY KEY REFERENCES vc_partial_qa.dispatch(op), payment text NOT NULL,
      refund text UNIQUE NOT NULL, evidence text UNIQUE NOT NULL, adjustment text UNIQUE NOT NULL,
      amount bigint NOT NULL CHECK(amount>0), currency text NOT NULL
    )`);
}

export function postgresRegistry(db,run) {
  return store(db,run,false);
}

// Only for offline recovery into an isolated candidate. The caller must
// authenticate the original complete intent manifest and both backups.
// projectPartials rejects missing/extra/ambiguous provider evidence BEFORE
// this transaction. A normal reserve or retry never creates a lost posting.
export async function rebuildApprovedPartials({db,run,approved,watch,history}) {
  if(!approved || approved.run!==run || !Array.isArray(approved.inputs) ||
      !approved.inputs.length || approved.inputs.length!==approved.count)
    throw Error("Unauthenticated scope");
  const {merchant,order,inputs}=approved;
  return projectPartials({watch,merchant,order,inputs,history,registry:store(db,run,true)});
}

function store(db,run,rebuild) {
  return {
    async reserve(operation,index) {
      return (await db.query("INSERT INTO vc_partial_qa.dispatch VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING op",
        [operation,run,index])).rowCount===1;
    },
    // A rollback check never replaces a missing reservation.
    async reserved(operation,index) {
      return (await db.query("SELECT 1 FROM vc_partial_qa.dispatch WHERE op=$1 AND run=$2 AND ordinal=$3",
        [operation,run,index])).rowCount===1;
    },
    async record(rows) {
      await db.query("BEGIN");
      try{
        if(rebuild){
          const scope=await db.query("SELECT run FROM vc_partial_qa.runs WHERE run=$1 FOR UPDATE",[run]);
          if(scope.rowCount!==1)throw Error("Missing registry backup");
          const prior=await db.query("SELECT op,ordinal FROM vc_partial_qa.dispatch WHERE run=$1 ORDER BY ordinal FOR UPDATE",[run]);
          for(const old of prior.rows){
            if(rows[old.ordinal]?.operation!==old.op)throw Error("Conflicting intent");
          }
          // No blind reserve. Only operations matched to an exact successful
          // refund may be reinserted, atomically with their verified postings.
          for(const [i,row] of rows.entries()){
            if(!prior.rows.some(r=>r.ordinal===i))
              await db.query("INSERT INTO vc_partial_qa.dispatch VALUES($1,$2,$3)",[row.operation,run,i]);
          }
        }
        let added=0;
        for(const row of [...rows].sort((a,b)=>a.operation.localeCompare(b.operation))){
          const values=[row.operation,row.payment,row.refund,row.evidence,row.adjustment,row.amount,row.currency];
          const r=await db.query(`INSERT INTO vc_partial_qa.postings
            SELECT $1,$2,$3,$4,$5,$6::bigint,$7 WHERE EXISTS (
              SELECT 1 FROM vc_partial_qa.dispatch WHERE op=$1 AND run=$8)
            ON CONFLICT DO NOTHING RETURNING op`,[...values,run]);
          if(r.rowCount===1){added++;continue;}
          const match=await db.query(`SELECT 1 FROM vc_partial_qa.postings p JOIN vc_partial_qa.dispatch d USING(op)
            WHERE p.op=$1 AND p.payment=$2 AND p.refund=$3 AND p.evidence=$4 AND p.adjustment=$5
            AND p.amount=$6 AND p.currency=$7 AND d.run=$8`,[...values,run]);
          if(match.rowCount!==1)throw Error("Conflicting external record");
        }
        await db.query("COMMIT");
        return added;
      }catch(e){await db.query("ROLLBACK");throw e;}
    },
    async count(){
      return (await db.query(`SELECT count(*)::int AS posted,coalesce(sum(p.amount),0)::text AS net,
        count(DISTINCT p.refund)::int AS unique_refunds, count(DISTINCT p.payment)::int AS payments
        FROM vc_partial_qa.postings p JOIN vc_partial_qa.dispatch d USING(op) WHERE d.run=$1`,[run])).rows[0];
    }
  };
}
