import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import type MySql from "mysql2/promise";
import { spawn, spawnSync } from "node:child_process";
let mysql: typeof MySql;
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "../contracts";
import { createInactiveR4ClarificationProposals } from "../whatsappR4ClarificationProposal";
import { createInactiveR4QuestionClaims } from "../whatsappR4QuestionClaim";
import type { R4ClarificationTargetProof, R4QuestionClaimRow, R4QuestionClaimStorage } from "../whatsappR4QuestionClaim";
import type { R4WhatsAppBindingInput, R4WhatsAppQuotedReply } from "../whatsappR4QuestionBinding";
import { bindInactiveR4Transport, readInactiveR4OriginalQuestionReceipt, type R4TrustedTransportRead, type R4TransportCandidate } from "../whatsappR4TransportContract";
type Conn = Awaited<ReturnType<typeof MySql.createConnection>>;
const opt = {host:'127.0.0.1', port:4000, user:'root', connectTimeout:4000};
async function rows(c:Conn, sql:string, args:unknown[] = []): Promise<any[]> {
  const [result] = await c.query(sql,args);
  return result as any[];
}
async function connect() {
  for (let i=0; i<60; i++) {
    try { return await mysql.createConnection(opt); }
    catch (err) { if (i===59) throw err; await new Promise(r=>setTimeout(r,1500)); }
  }
  throw new Error('TiDB did not start');
}
function storage(c:Conn, fault?:'lose-ack'|'rollback', afterRead?:()=>Promise<void>, recordClock?:(now:number)=>void): R4QuestionClaimStorage {
  return {
    async insertIfAbsent(key, row) {
      try {
        await c.execute('INSERT INTO questions VALUES (?,?,?,?,?,?)', [key,row.version,row.state,row.snapshot.scope.ownerUserId,Date.parse(row.snapshot.pending.expiresAt),JSON.stringify(row)]);
        return true;
      } catch (err) { if ((err as {code?:string}).code==='ER_DUP_ENTRY') return false; throw err; }
    },
    async readExact(key) {
      const [r] = await rows(c,'SELECT payload FROM questions WHERE op_key=?',[key]);
      if (afterRead) await afterRead();
      return r ? JSON.parse(r.payload) : null;
    },
    async reserveReplyObservation(input) {
      const {key,expectedVersion,sourceKey,messageKey,fingerprint,now}=input;
      await c.query('BEGIN PESSIMISTIC');
      let done=false;
      try {
        const [q]=await rows(c,'SELECT version_no, q_state, owner_id, expiry FROM questions WHERE op_key=? FOR UPDATE',[key]);
        if (!q || q.version_no!==expectedVersion || q.q_state!=='available') return null;
        const [authority]=await rows(c,'SELECT active FROM authority WHERE owner_id=? FOR UPDATE',[q.owner_id]);
        const [clock]=await rows(c,'SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS SIGNED) AS now_ms');
        recordClock?.(+clock.now_ms);
        if (!authority || +authority.active!==1 || +q.expiry<=Math.max(Date.parse(now),+clock.now_ms)) return null;
        const readBy = async (index:'source_key'|'message_key', value:string) =>
          (await rows(c,'SELECT op_key AS k, version_no AS v, source_key AS s, message_key AS m, fingerprint AS f FROM observations WHERE '+index+'=? FOR UPDATE',[value]))[0];
        const bySource=await readBy('source_key',sourceKey);
        const byMessage=await readBy('message_key',messageKey);
        const matches=(r:any)=>r && r.k===key && r.v===expectedVersion && r.s===sourceKey && r.m===messageKey && r.f===fingerprint;
        if ((bySource || byMessage) && (!matches(bySource) || !matches(byMessage))) return null;
        const kind=bySource ? 'replayed' : 'recorded';
        if (!bySource) await c.execute('INSERT INTO observations VALUES (?,?,?,?,?)',[key,expectedVersion,sourceKey,messageKey,fingerprint]);
        if (fault==='rollback') throw new Error('lab fault before commit');
        await c.commit();
        done=true;
        if (fault==='lose-ack') throw new Error('lab suppresses the driver acknowledgement after commit');
        return {kind,observation:{key,version:expectedVersion,sourceKey,messageKey,fingerprint}};
      } catch (err) { if ((err as {code?:string}).code==='ER_DUP_ENTRY') return null; throw err; }
      finally { if (!done) await c.rollback(); }
    },
  };
}

function makeQuestion(id: "older" | "newer", modality: R4WhatsAppQuotedReply["modality"], current: number, scenario: string) {
  const start = id === "older" ? -9000 : -5000;
  const iso = (delta: number) => new Date(current + delta).toISOString();
  const scope = { ownerUserId: 17, channelPhoneNumberId: "fixture:channel", conversationRef: "fixture:conversation:" + modality + ":" + scenario };
  const key = modality + ":" + scenario + ":" + id;
  const operationKey = "fixture:op:" + key;
  const questionRef = "fixture:question:" + key;
  const questionRevision = "fixture:r1";
  const questionSourceRef = "fixture:question-source:" + key;
  const sourceRef = "fixture:prior:" + key;
  const observationId = sourceRef + ":obs:0";
  const providerMessageId = "fixture:out:" + key;
  const tag = { contractVersion: FOOD_OBSERVATION_SCHEMA_VERSION, resolverVersion: "fixture:resolver",
    policyVersion: "fixture:policy", lexiconRevision: "fixture:lexicon", knowledgeRevision: "fixture:knowledge" };
  const data = {
    snapshot: { scope, questionRevision, questionSourceRef, priorSourceRefs: [sourceRef],
      pending: { operationKey, ownerUserId: 17, versionTag: tag, effect: null,
        createdAt: iso(start), expiresAt: iso(120000), observationIds: [observationId],
        target: { mealLabel: "lanche", date: iso(0).slice(0,10) },
        question: { code: "quantity_missing", ref: questionRef } } },
    request: { operationKey, ownerUserId: 17, ...tag, now: iso(0), authorization: "active" },
    receipt: { kind: "authenticated-question-receipt", scope, operationKey, questionRef, questionRevision, questionSourceRef,
      providerMessageId, recordedAt: iso(start+1000) },
    reply: { kind: "authenticated-quoted-reply", scope, modality, providerMessageId: "fixture:in:" + key,
      quotedProviderMessageId: providerMessageId, sourceRef: "fixture:reply-source:" + key, receivedAt: iso(-1000) },
  } satisfies R4WhatsAppBindingInput;
  const target: R4ClarificationTargetProof = { kind: "authenticated-clarification-target",
    role: "ingredient-amount", operationKey, questionRef, questionRevision, observationId,
    priorSpan: { sourceRef, start: 0, end: 15 }, foodSurface: "pudim", ingredientSurface: "cacau" };
  return { ...data, target };
}


type Mode = R4WhatsAppQuotedReply["modality"];
type Fault = "none" | "missing-ack" | "missing-envelope" | "wrong-transcript" | "outage";
const text = "Pudim com 4 g de cacau";
function transportFixture(modality: Mode, now: number, scenario:string) {
  const old = makeQuestion("older",modality,now,scenario);
  const newest = makeQuestion("newer",modality,now,scenario);
  const dispatch = {dispatchRef:"fictional:dispatch:" + modality,scope:old.snapshot.scope,
    questionSourceRef:old.snapshot.questionSourceRef,target:old.target};
  const candidate: R4TransportCandidate = {dispatch, eventRef:"fictional:event",
    deliveredBytes:Buffer.from(text), ...(modality==="audio_transcript"?{transcriptRevision:"fictional:revision"}:{})};
  function getPort(fault:Fault): R4TrustedTransportRead {
    const common = { eventRef:"fictional:event",scope:old.snapshot.scope,
      providerMessageId:old.reply.providerMessageId,quotedProviderMessageId:old.reply.quotedProviderMessageId,
      providerTimestampSeconds:String(Date.parse(old.reply.receivedAt)/1000),sourceRef:old.reply.sourceRef };
    return {
      async readOriginalPrimaryDispatch() { return fault==="missing-ack"?null:{
        ...dispatch,primary:true,authorized:true,attempt:"original",
        providerMessageId:old.receipt.providerMessageId,recordedAt:old.receipt.recordedAt }; },
      async readAuthenticatedEnvelope() {
        if(fault==="outage") throw Error("synthetic source unavailable");
        if(fault==="missing-envelope") return null;
        return modality==="text"?{...common,modality,originalDecodedText:text}:
          {...common,modality,mediaRef:"fictional:media"};
      },
      async readAcceptedTranscript() { return { eventRef:"fictional:event",scope:old.snapshot.scope,
        mediaRef:"fictional:media",sourceRef:old.reply.sourceRef,acceptedText:text,
        revision:fault==="wrong-transcript"?"fictional:previous":"fictional:revision" }; },
    };
  }

  return {old,newest,dispatch,candidate,getPort};
}
type Scenario = "lose-ack" | "rollback";
const expiryRequestMs = 1780000000000;
const expiryCutoffMs = expiryRequestMs + 120250;
const expiryOffsets = [-125, 0, 125] as const;
const database = "ci_r4_process_recovery";
const program = process.argv[1];
const runChild = (args: string[]) => {
  const child = spawnSync(process.execPath, [...process.execArgv, program, ...args], {
    encoding: "utf8",
    timeout: 20000,
    maxBuffer: 65536,
    env: process.env.R4_DISPOSABLE_TIDB === "1" ? { R4_DISPOSABLE_TIDB: "1" } : {},
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.pid, child.pid);
  assert.notEqual(result.pid, process.pid);
  return result;
};
async function register(c: Conn, f: ReturnType<typeof transportFixture>) {
  const register = createInactiveR4QuestionClaims(storage(c));
  for (const sample of [f.old, f.newest]) {
    const dispatch = {dispatchRef:"fixture:dispatch:"+sample.snapshot.questionSourceRef,
      scope:sample.snapshot.scope,questionSourceRef:sample.snapshot.questionSourceRef,target:sample.target};
    const registrationTransport: R4TrustedTransportRead = {
      async readOriginalPrimaryDispatch(){return {...dispatch,primary:true,authorized:true,
        attempt:"original",providerMessageId:sample.receipt.providerMessageId,recordedAt:sample.receipt.recordedAt};},
      async readAuthenticatedEnvelope(){throw new Error("envelope unavailable during registration");},
      async readAcceptedTranscript(){throw new Error("transcript unavailable during registration");},
    };
    const receipt = await readInactiveR4OriginalQuestionReceipt(registrationTransport, dispatch);
    assert.equal(receipt.status, "receipt-confirmed");
    if (receipt.status !== "receipt-confirmed") throw new Error("receipt not verified");
    assert.equal(await register.recordWithClarificationTarget({snapshot:sample.snapshot,
      request:sample.request, receipt:receipt.receipt, target:receipt.target}), true);
  }
}
async function executePhase(phase: string, modality: Mode, scenario: Scenario, clock: number, expiryOffset?: number) {
  assert.ok(phase === "record-and-interrupt" || phase === "recover" || phase === "register" || phase === "concurrent" || phase === "revocation" || phase === "denied-reconnect" || phase === "expiry" || phase === "expiry-reconnect");
  assert.ok(modality === "text" || modality === "audio_transcript");
  assert.ok(scenario === "lose-ack" || scenario === "rollback");
  assert.ok(Number.isSafeInteger(clock) && clock > 0);
  const c = await mysql.createConnection({...opt, database});
  try {
    const sessionId = Number((await rows(c, "SELECT CONNECTION_ID() AS id"))[0].id);
    assert.ok(Number.isSafeInteger(sessionId) && sessionId > 0);
    const f = transportFixture(modality, clock, scenario);
    if (expiryOffset !== undefined) {
      assert.ok(expiryOffsets.some(offset => offset === expiryOffset));
      assert.equal(clock,expiryRequestMs);
      f.old.snapshot.pending.expiresAt = new Date(expiryCutoffMs).toISOString();
      f.newest.snapshot.pending.expiresAt = new Date(expiryCutoffMs + 120000).toISOString();
      await c.query("SET SESSION timestamp = ?",[expiryRequestMs / 1000]);
    }
    const first = phase === "record-and-interrupt";
    if (first || phase === "register") await register(c, f);
    if (phase === "register") return {pid:process.pid,sessionId,phase};
    const questionRows = () => rows(c, "SELECT op_key, version_no, q_state, owner_id, expiry, HEX(payload) AS payload FROM questions ORDER BY op_key");
    const beforeProposal = await questionRows();
    const bound = await bindInactiveR4Transport(f.getPort("none"), f.candidate);
    assert.equal(bound.status, "bound");
    if (bound.status !== "bound") throw new Error("transport not bound");
    const waitAtRead = phase === "concurrent" || phase === "revocation" || phase === "expiry" ? () => new Promise<void>((resolve,reject) => {
      if (!process.send) return reject(new Error("missing test IPC"));
      const timer = setTimeout(() => reject(new Error("concurrency barrier timed out")), 8000);
      process.once("message", message => {
        clearTimeout(timer);
        if (message !== "release") return reject(new Error("invalid concurrency release"));
        resolve();
      });
      process.send("read-complete");
    }) : undefined;
    const expectedDbClock = expiryOffset === undefined ? undefined : expiryCutoffMs + expiryOffset;
    const observedDbClocks: number[] = [];
    const afterRead = expectedDbClock === undefined ? waitAtRead : async () => {
      const [beforeClock] = await rows(c,"SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS SIGNED) AS now_ms");
      assert.equal(+beforeClock.now_ms,expiryRequestMs);
      await waitAtRead?.();
      await c.query("SET SESSION timestamp = ?",[expectedDbClock / 1000]);
    };
    const durable = storage(c, first ? scenario : undefined, afterRead,
      expectedDbClock === undefined ? undefined : value => observedDbClocks.push(value));
    const reservations: string[] = [];
    const instrumented: R4QuestionClaimStorage = {
      ...durable,
      async reserveReplyObservation(input) {
        const result = await durable.reserveReplyObservation(input);
        reservations.push(result?.kind ?? "not-reserved");
        return result;
      },
    };
    const proposal = await createInactiveR4ClarificationProposals(
      instrumented, bound.authenticatedInput, {async load(){return [];}},
    ).propose({request:f.old.request, reply:bound.reply, deliveredBytes:f.candidate.deliveredBytes});
    if (first) {
      assert.deepEqual(proposal, {status:"pending", reason:"storage-unavailable"});
    } else if (phase === "revocation" || phase === "denied-reconnect" || (expiryOffset !== undefined && expiryOffset >= 0)) {
      assert.deepEqual(proposal, {status:"pending", reason:"observation-not-confirmed"});
    } else {
      assert.equal(proposal.status, "proposal");
      if (proposal.status !== "proposal") throw new Error("recovery did not produce the exact proposal");
      assert.deepEqual(proposal.proposal.target, f.old.target);
      assert.notDeepEqual(proposal.proposal.target, f.newest.target);
      const {value,unit,anchor,evidenceId} = proposal.proposal.amount;
      assert.deepEqual({value,unit,anchor},{value:4,unit:"g",anchor:{sourceRef:f.old.reply.sourceRef,start:10,end:13}});
      assert.ok(typeof evidenceId === "string" && evidenceId.length > 0);
    }
    assert.deepEqual(await questionRows(), beforeProposal);
    if (expectedDbClock !== undefined) assert.deepEqual(observedDbClocks,[expectedDbClock]);
    return {pid:process.pid,sessionId,phase,proposal,reservations,observedDbClocks};
  } finally { await c.end(); }
}
async function runConcurrent(a: string[], options: {
  count: 1; phase: "concurrent" | "revocation" | "expiry"; beforeRelease: () => Promise<void>;
} | undefined = undefined) {
  type PhaseOutcome = Awaited<ReturnType<typeof executePhase>>;
  const peers = Array.from({length: options?.count ?? 2}, () => spawn(process.execPath,
    [...process.execArgv,program,"--phase",options?.phase ?? "concurrent",...a], {
    stdio:["ignore","pipe","pipe","ipc"],env:{R4_DISPOSABLE_TIDB:"1"},
  }));
  let reads = 0;
  try {
    return await Promise.all(peers.map(child => new Promise<PhaseOutcome>((resolve,reject) => {
      let ready = false, stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("concurrent child timed out")); }, 18000);
      assert.ok(child.stdout && child.stderr);
      child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
      child.on("message", msg => {
        if (msg !== "read-complete" || ready) return reject(new Error("unexpected concurrency barrier event"));
        ready = true;
        if (++reads === peers.length) {
          Promise.resolve().then(() => options?.beforeRelease()).then(() => {
            for (const peer of peers) peer.send("release", e => { if (e) reject(e); });
          }).catch(reject);
        }
      });
      child.once("error", e => { clearTimeout(timer); reject(e); });
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        try {
          assert.equal(signal,null);
          assert.equal(code,0,stderr);
          assert.equal(ready,true);
          const outcome = JSON.parse(stdout) as PhaseOutcome;
          assert.equal(outcome.pid,child.pid);
          resolve(outcome);
        } catch (e) { reject(e); }
      });
    })));
  } finally {
    for (const peer of peers) if (peer.exitCode === null && peer.signalCode === null) peer.kill("SIGKILL");
  }
}
async function main() {
  const [mode, phase, modality, scenario, clock, offset] = process.argv.slice(2);
  if (mode === "--echo-fixture") {
    const sample = transportFixture("text", 1770000000000, "lose-ack");
    console.log(JSON.stringify({pid:process.pid, target:sample.old.target, bytes:sample.candidate.deliveredBytes.toString()}));
    return;
  }
  if (mode === "--preflight") {
    const a = runChild(["--echo-fixture"]), b = runChild(["--echo-fixture"]);
    assert.notEqual(a.pid,b.pid);
    assert.deepEqual(a.target,b.target);
    assert.equal(a.bytes,b.bytes);
    console.log(JSON.stringify({preflight:"two processes, deterministic synthetic input", databaseTested:false}));
    return;
  }
  assert.equal(process.env.R4_DISPOSABLE_TIDB, "1", "requires the existing network-isolated disposable lab");
  assert.ok(mode === "--phase" || mode === "--exercise");
  mysql = (await import("mysql2/promise")).default;
  if (mode === "--phase") {
    console.log(JSON.stringify(await executePhase(phase, modality as Mode, scenario as Scenario, Number(clock), offset === undefined ? undefined : Number(offset))));
    if (process.connected) process.disconnect?.();
    return;
  }
  const c = await connect();
  try {
    assert.match((await rows(c, "SELECT VERSION() AS engine"))[0].engine, /TiDB.*v8\.5\.1/i);
    await c.query("CREATE DATABASE ci_r4_process_recovery");
    await c.query("USE ci_r4_process_recovery");
    await c.query("CREATE TABLE questions (op_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, version_no INT NOT NULL, q_state VARCHAR(12) NOT NULL, owner_id INT NOT NULL, expiry BIGINT NOT NULL, payload TEXT NOT NULL)");
    await c.query("CREATE TABLE authority (owner_id INT PRIMARY KEY, active INT NOT NULL)");
    await c.query("INSERT INTO authority VALUES (17,1)");
    await c.query("CREATE TABLE observations (op_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, version_no INT NOT NULL, source_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, message_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE, fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL)");
    const questions = () => rows(c, "SELECT op_key, version_no, q_state, owner_id, expiry, HEX(payload) AS payload FROM questions ORDER BY op_key");
    const markers = () => rows(c, "SELECT * FROM observations ORDER BY source_key");
    const outcomes = [];
    for (const m of ["text", "audio_transcript"] as const) for (const s of ["lose-ack", "rollback"] as const) {
      const [now] = await rows(c, "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))) * 1000 AS ms");
      const inputs = [m, s, String(now.ms)];
      const before = await questions(), beforeMarks = await markers();
      const a = runChild(["--phase","record-and-interrupt",...inputs]);
      assert.equal(a.phase,"record-and-interrupt");
      const recorded = await questions(), interrupted = await markers();
      assert.equal(recorded.length, before.length + 2);
      assert.equal(interrupted.length, beforeMarks.length + (s === "lose-ack" ? 1 : 0));
      const b = runChild(["--phase","recover",...inputs]);
      assert.equal(b.phase,"recover");
      const recovered = await markers();
      assert.equal(recovered.length, beforeMarks.length + 1);
      if (s === "lose-ack") assert.deepEqual(recovered, interrupted);
      if (s === "rollback") assert.deepEqual(interrupted, beforeMarks);
      const d = runChild(["--phase","recover",...inputs]);
      assert.equal(new Set([a.pid,b.pid,d.pid]).size,3);
      assert.equal(new Set([a.sessionId,b.sessionId,d.sessionId]).size,3);
      assert.deepEqual(b.proposal,d.proposal);
      assert.deepEqual(await questions(),recorded);
      assert.deepEqual(await markers(),recovered);
      outcomes.push({modality:m,scenario:s,processes:[a.pid,b.pid,d.pid],sessions:[a.sessionId,b.sessionId,d.sessionId],
        countBefore:beforeMarks.length,countInterrupted:interrupted.length,countAfter:recovered.length});
    }
    const concurrent = [];
    for (const m of ["text","audio_transcript"] as const) {
      // Independent fixture after the recovery cases; keep the accepted recovery evidence above intact.
      await c.query("DELETE FROM observations");
      await c.query("DELETE FROM questions");
      const [now] = await rows(c, "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))) * 1000 AS ms");
      const inputs = [m,"lose-ack",String(now.ms)];
      const registered = runChild(["--phase","register",...inputs]);
      assert.equal(registered.phase,"register");
      const before = await questions();
      assert.equal(before.length,2);
      assert.deepEqual(await markers(),[]);
      const [a,b] = await runConcurrent(inputs);
      assert.notEqual(a.pid,b.pid);
      assert.notEqual(a.sessionId,b.sessionId);
      assert.deepEqual([a.reservations,b.reservations].sort(),[["recorded"],["replayed"]]);
      assert.deepEqual(a.proposal,b.proposal);
      assert.deepEqual(await questions(),before);
      const after = await markers();
      assert.equal(after.length,1);
      const reconnect = runChild(["--phase","recover",...inputs]);
      assert.equal(new Set([a.sessionId,b.sessionId,reconnect.sessionId]).size,3);
      assert.deepEqual(reconnect.reservations,["replayed"]);
      assert.deepEqual(reconnect.proposal,a.proposal);
      assert.deepEqual(await markers(),after);
      assert.deepEqual(await questions(),before);
      concurrent.push({modality:m,processes:[a.pid,b.pid,reconnect.pid],sessions:[a.sessionId,b.sessionId,reconnect.sessionId],
        outcomes:[a.reservations?.[0],b.reservations?.[0]],reconnect:reconnect.reservations[0],markers:after.length});
    }
    const revocation = [];
    const controllerSession = Number((await rows(c,"SELECT CONNECTION_ID() AS id"))[0].id);
    assert.ok(Number.isSafeInteger(controllerSession) && controllerSession > 0);
    const authority = async () => Number((await rows(c,"SELECT active FROM authority WHERE owner_id=17"))[0].active);
    for (const m of ["text","audio_transcript"] as const) for (const revoked of [false,true]) {
      await c.query("DELETE FROM observations");
      await c.query("DELETE FROM questions");
      await c.query("UPDATE authority SET active=1 WHERE owner_id=17");
      const [now] = await rows(c, "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))) * 1000 AS ms");
      const inputs = [m,"lose-ack",String(now.ms)];
      const registered = runChild(["--phase","register",...inputs]);
      const baseline = await questions();
      assert.equal(baseline.length,2);
      let barrierReached = false;
      const [observed] = await runConcurrent(inputs, {
        count:1, phase:revoked ? "revocation" : "concurrent",
        async beforeRelease() {
          assert.equal(await authority(),1);
          assert.deepEqual(await markers(),[]);
          if (revoked) await c.query("UPDATE authority SET active=0 WHERE owner_id=17");
          assert.equal(await authority(),revoked ? 0 : 1);
          barrierReached = true;
        },
      });
      assert.equal(barrierReached,true);
      assert.deepEqual(observed.reservations,revoked ? ["not-reserved"] : ["recorded"]);
      assert.deepEqual(await questions(),baseline);
      const after = await markers();
      assert.equal(after.length,revoked ? 0 : 1);
      const reconnect = runChild(["--phase",revoked ? "denied-reconnect" : "recover",...inputs]);
      assert.equal(new Set([controllerSession,registered.sessionId,observed.sessionId,reconnect.sessionId]).size,4);
      assert.equal(new Set([process.pid,registered.pid,observed.pid,reconnect.pid]).size,4);
      assert.deepEqual(reconnect.reservations,revoked ? ["not-reserved"] : ["replayed"]);
      assert.deepEqual(reconnect.proposal,observed.proposal);
      assert.deepEqual(await markers(),after);
      assert.deepEqual(await questions(),baseline);
      assert.equal(await authority(),revoked ? 0 : 1);
      revocation.push({modality:m,revoked,afterReadBeforeRelease:barrierReached,controllerSession,
        readerSession:observed.sessionId,reconnectSession:reconnect.sessionId,outcome:observed.proposal?.status,
        reservations:observed.reservations,reconnect:reconnect.reservations,markers:after.length});
    }
    const expiry = [];
    await c.query("UPDATE authority SET active=1 WHERE owner_id=17");
    for (const modality of ["text","audio_transcript"] as const) for (const offset of expiryOffsets) {
      await c.query("DELETE FROM observations");
      await c.query("DELETE FROM questions");
      assert.equal(await authority(),1);
      const inputs = [modality,"lose-ack",String(expiryRequestMs),String(offset)];
      const registered = runChild(["--phase","register",...inputs]);
      const before = await questions();
      assert.deepEqual(before.map(row=>+row.expiry).sort((a,b)=>a-b),[expiryCutoffMs,expiryCutoffMs+120000]);
      const [observed] = await runConcurrent(inputs, {
        count:1, phase:"expiry",
        async beforeRelease() {
          assert.equal(await authority(),1);
          assert.deepEqual(await questions(),before);
          assert.deepEqual(await markers(),[]);
        },
      });
      const after = await markers();
      const expired = offset >= 0;
      assert.deepEqual(observed.reservations,expired ? ["not-reserved"] : ["recorded"]);
      assert.equal(after.length,expired ? 0 : 1);
      const reconnect = runChild(["--phase","expiry-reconnect",...inputs]);
      assert.equal(new Set([controllerSession,registered.sessionId,observed.sessionId,reconnect.sessionId]).size,4);
      assert.deepEqual(reconnect.reservations,expired ? ["not-reserved"] : ["replayed"]);
      assert.deepEqual(reconnect.proposal,observed.proposal);
      assert.deepEqual(await questions(),before);
      assert.deepEqual(await markers(),after);
      assert.equal(await authority(),1);
      expiry.push({modality,offset,cutoffMs:expiryCutoffMs,requestMs:expiryRequestMs,
        readerClockMs:observed.observedDbClocks?.[0],reconnectClockMs:reconnect.observedDbClocks?.[0],
        controllerSession,readerSession:observed.sessionId,reconnectSession:reconnect.sessionId,
        outcome:observed.proposal?.status,reservations:observed.reservations,reconnect:reconnect.reservations,markers:after.length});
    }
    const expiryReplay = [];
    for (const modality of ["text","audio_transcript"] as const) for (const offset of [0,125] as const) {
      await c.query("DELETE FROM observations");
      await c.query("DELETE FROM questions");
      assert.equal(await authority(),1);
      const fixture = [modality,"lose-ack",String(expiryRequestMs)];
      const beforeExpiry = [...fixture,"-125"];
      const registered = runChild(["--phase","register",...beforeExpiry]);
      const snapshot = await questions();
      assert.deepEqual(snapshot.map(row=>+row.expiry).sort((a,b)=>a-b),[expiryCutoffMs,expiryCutoffMs+120000]);
      assert.deepEqual(await markers(),[]);
      const [accepted] = await runConcurrent(beforeExpiry, {
        count:1, phase:"expiry",
        async beforeRelease() {
          assert.deepEqual(await questions(),snapshot);
          assert.equal(await authority(),1);
        },
      });
      assert.deepEqual(accepted.reservations,["recorded"]);
      const acceptedMarkers = await markers();
      assert.equal(acceptedMarkers.length,1);
      assert.deepEqual(await questions(),snapshot);
      const reconnect = runChild(["--phase","expiry-reconnect",...fixture,String(offset)]);
      assert.equal(new Set([controllerSession,registered.sessionId,accepted.sessionId,reconnect.sessionId]).size,4);
      assert.equal(new Set([process.pid,registered.pid,accepted.pid,reconnect.pid]).size,4);
      assert.deepEqual(reconnect.reservations,["not-reserved"]);
      assert.deepEqual(await markers(),acceptedMarkers);
      assert.deepEqual(await questions(),snapshot);
      assert.equal(await authority(),1);
      expiryReplay.push({modality,offset,cutoffMs:expiryCutoffMs,firstClockMs:accepted.observedDbClocks?.[0],
        reconnectClockMs:reconnect.observedDbClocks?.[0],sessions:[controllerSession,registered.sessionId,accepted.sessionId,reconnect.sessionId],
        firstOutcome:accepted.proposal?.status,reconnectOutcome:reconnect.proposal?.status,first:accepted.reservations,
        reconnect:reconnect.reservations,markers:acceptedMarkers.length,markersUnchanged:true,questionsUnchanged:true});
    }
    const result = JSON.stringify({outcomes,concurrent,revocation,expiry,expiryReplay},null,2);
    if (process.env.EVIDENCE_DIR) writeFileSync(process.env.EVIDENCE_DIR+"/result.json", result);
    else console.log(result);
  } finally { await c.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
