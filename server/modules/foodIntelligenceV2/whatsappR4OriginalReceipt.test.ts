import { expect, it, vi } from "vitest";
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import { createInactiveR4ClarificationProposals } from "./whatsappR4ClarificationProposal";
import { createInactiveR4QuestionClaims } from "./whatsappR4QuestionClaim";
import type { R4ClarificationTargetProof, R4QuestionClaimRow, R4QuestionClaimStorage, R4StoredClaim } from "./whatsappR4QuestionClaim";
import type { R4WhatsAppBindingInput, R4WhatsAppQuotedReply } from "./whatsappR4QuestionBinding";
import { bindInactiveR4Transport, readInactiveR4OriginalQuestionReceipt, type R4TrustedTransportRead, type R4TransportCandidate } from "./whatsappR4TransportContract";

// All authority, data and persistence here are fictional; product logic is unmodified.
function makeQuestion(id: "older" | "newer", modality: R4WhatsAppQuotedReply["modality"], current: number) {
  const start = id === "older" ? -9000 : -5000;
  const iso = (delta: number) => new Date(current + delta).toISOString();
  const scope = { ownerUserId: 17, channelPhoneNumberId: "fixture:channel", conversationRef: "fixture:conversation:" + modality };
  const key = modality + ":" + id;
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

const now = Date.parse("2030-12-01T11:00:00.000Z");
const text = "Pudim com 4 g de cacau";
type Mode = R4WhatsAppQuotedReply["modality"];
type Fault = "none" | "missing-ack" | "missing-envelope" | "wrong-transcript" | "outage";
function createFixture(modality: Mode) {
  const old = makeQuestion("older", modality, now);
  const newest = makeQuestion("newer", modality, now);
  const rows = new Map<string, R4QuestionClaimRow>();
  const deliveries = new Map<string, R4StoredClaim>();
  const active = { value: true };
  let writes = 0;
  const reserve = vi.fn<R4QuestionClaimStorage["reserveReplyObservation"]>(async mutation => {
    const row = rows.get(mutation.key);
    if (!row || row.version !== mutation.expectedVersion || !active.value ||
        Date.parse(row.snapshot.pending.expiresAt) <= Date.parse(mutation.now)) return null;
    const {key, expectedVersion:version, sourceKey, messageKey, fingerprint} = mutation;
    const existing = deliveries.get(sourceKey);
    const byMessage = deliveries.get(messageKey);
    if (existing || byMessage) {
      if (!existing || existing !== byMessage || existing.key !== key ||
          existing.version !== version || existing.fingerprint !== fingerprint) return null;
      return { kind:"replayed", observation:existing };
    }
    const observation = { key, version, sourceKey, messageKey, fingerprint };
    deliveries.set(sourceKey, observation);
    deliveries.set(messageKey, observation);
    writes++;
    return { kind:"recorded", observation };
  });
  const storage: R4QuestionClaimStorage = {
    async insertIfAbsent(key,row) { if (rows.has(key)) return false; rows.set(key,structuredClone(row)); return true; },
    readExact: vi.fn(async key => { const row=rows.get(key); return row?structuredClone(row):null; }),
    reserveReplyObservation: reserve,
  };
  const lexicon = { load: vi.fn(async () => []) };
  const registration = createInactiveR4QuestionClaims(storage);
  const prepare = async () => {
    expect(await registration.recordWithClarificationTarget(old)).toBe(true);
    expect(await registration.recordWithClarificationTarget(newest)).toBe(true);
  };
  const dispatch = {dispatchRef:"fictional:dispatch",scope:old.snapshot.scope,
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
  async function run(fault:Fault="none", request=old.request, raw=candidate.deliveredBytes) {
    const deliveredBytes=Uint8Array.from(raw);
    const transport=await bindInactiveR4Transport(getPort(fault),{...candidate,deliveredBytes});
    if(transport.status==="pending") return {transport,proposal:null};
    const proposals=createInactiveR4ClarificationProposals(storage,transport.authenticatedInput,lexicon);
    return {transport,proposal:await proposals.propose({request,reply:transport.reply,deliveredBytes})};
  }
  return {old,newest,dispatch,getPort,registration,rows,writes:()=>writes,deliveries,reserve,storage,lexicon,active,prepare,run};
}
  for(const modality of ["text","audio_transcript"] as const){
    it("binds only the cited older occurrence for "+modality,async()=>{
      const f=createFixture(modality);await f.prepare();
      const pristine=structuredClone([...f.rows.entries()]);
      const r=await f.run();
      expect(r.transport.status).toBe("bound");
      expect(r.proposal).toMatchObject({status:"proposal",proposal:{target:f.old.target,
        amount:{value:4,unit:"g",anchor:{sourceRef:f.old.reply.sourceRef,start:10,end:13}}}});
      const transferred=await f.run("none",f.newest.request);
      expect(transferred.transport.status).toBe("bound");
      expect(transferred.proposal).toMatchObject({status:"pending"});
      expect(f.writes()).toBe(1);
      expect([...f.rows.entries()]).toEqual(pristine);
    });
    it("keeps one marker and its diagnostics on replay for "+modality,async()=>{
      const f=createFixture(modality);await f.prepare();
      const a=await f.run();
      const b=await f.run("none",{...f.old.request,now:new Date(now+5000).toISOString()});
      expect(a.proposal).toMatchObject({status:"proposal"});
      expect(b.proposal).toEqual(a.proposal);
      expect(f.writes()).toBe(1);
      expect(f.deliveries.size).toBe(2);
      expect(f.reserve).toHaveBeenCalledTimes(2);
    });
    it("performs no second write after downstream revocation for "+modality,async()=>{
      const f=createFixture(modality);await f.prepare();
      const a=await f.run();expect(a.proposal).toMatchObject({status:"proposal"});
      f.active.value=false;
      const b=await f.run();
      expect(b.transport.status).toBe("bound");
      expect(b.proposal).toEqual({status:"pending",reason:"observation-not-confirmed"});
      expect(f.writes()).toBe(1);
    });
    const perModality: [Fault,string][] = [["missing-ack","primary-unverified"],["missing-envelope","envelope-unverified"],["outage","authority-unavailable"]];
    if(modality==="audio_transcript") perModality.push(["wrong-transcript","transcript-unverified"]);
    for(const [fault,reason] of perModality) it("stops before downstream reads after "+fault+" for "+modality,async()=>{
      const f=createFixture(modality);await f.prepare();
      expect(await f.run(fault)).toEqual({transport:{status:"pending",reason},proposal:null});
      expect(f.storage.readExact).not.toHaveBeenCalled();
      expect(f.reserve).not.toHaveBeenCalled();
      expect(f.lexicon.load).not.toHaveBeenCalled();
      expect(f.writes()).toBe(0);
    });
    it("stops changed exact bytes before downstream reads for "+modality,async()=>{
      const f=createFixture(modality);await f.prepare();
      expect(await f.run("none",f.old.request,Buffer.from("Pudim com 5 g de cacau")))
        .toEqual({transport:{status:"pending",reason:"content-divergent"},proposal:null});
      expect(f.storage.readExact).not.toHaveBeenCalled();
      expect(f.reserve).not.toHaveBeenCalled();
      expect(f.lexicon.load).not.toHaveBeenCalled();
    });
  }

it("registers the original receipt before reading any reply or transcript", async () => {
  const f=createFixture("text");
  const original=f.getPort("none");
  const source = { ...original, readAuthenticatedEnvelope: vi.fn(original.readAuthenticatedEnvelope),
    readAcceptedTranscript: vi.fn(original.readAcceptedTranscript) };
  const result=await readInactiveR4OriginalQuestionReceipt(source,f.dispatch);
  expect(result.status).toBe("receipt-confirmed");
  if(result.status!=="receipt-confirmed") throw Error("expected receipt");
  expect(result.receipt).toEqual(f.old.receipt);
  expect(result.target).toEqual(f.old.target);
  expect(Object.isFrozen(result.receipt.scope)).toBe(true);
  expect(Object.isFrozen(result.target.priorSpan)).toBe(true);
  expect(await f.registration.recordWithClarificationTarget({snapshot:f.old.snapshot,request:f.old.request,
    receipt:result.receipt,target:result.target})).toBe(true);
  expect(source.readAuthenticatedEnvelope).not.toHaveBeenCalled();
  expect(source.readAcceptedTranscript).not.toHaveBeenCalled();
  expect(f.writes()).toBe(0);
  expect(f.rows.size).toBe(1);
  expect((await f.run()).proposal).toMatchObject({status:"proposal",proposal:{target:f.old.target}});
  expect(f.writes()).toBe(1);
});
it("cannot register with an unauthorised substitute or missing original receipt", async () => {
  const f=createFixture("text");
  const missing=await readInactiveR4OriginalQuestionReceipt(f.getPort("missing-ack"),f.dispatch);
  expect(missing).toEqual({status:"pending",reason:"primary-unverified"});
  const original=await f.getPort("none").readOriginalPrimaryDispatch(f.dispatch.dispatchRef);
  if(!original) throw Error("expected fixture");
  const swapped={...original,providerMessageId:"fictional:replacement",target:f.newest.target};
  expect(await readInactiveR4OriginalQuestionReceipt({async readOriginalPrimaryDispatch(){return swapped;}},f.dispatch))
    .toEqual({status:"pending",reason:"primary-unverified"});
  expect(f.rows.size).toBe(0);
  expect(f.reserve).not.toHaveBeenCalled();
});
it("keeps the initial stored receipt despite a later conflicting ACK", async () => {
  const f=createFixture("audio_transcript");
  const source=f.getPort("none");
  const original=await readInactiveR4OriginalQuestionReceipt(source,f.dispatch);
  if(original.status!=="receipt-confirmed") throw Error("expected receipt");
  const insert={snapshot:f.old.snapshot,request:f.old.request,receipt:original.receipt,target:original.target};
  expect(await f.registration.recordWithClarificationTarget(insert)).toBe(true);
  const initial=structuredClone([...f.rows]);
  const ack=await source.readOriginalPrimaryDispatch(f.dispatch.dispatchRef);
  if(!ack)throw Error("expected fixture");
  const altered=await readInactiveR4OriginalQuestionReceipt({async readOriginalPrimaryDispatch(){
    return {...ack,providerMessageId:"fictional:second-id"};
  }},f.dispatch);
  if(altered.status!=="receipt-confirmed") throw Error("expected source response");
  expect(await f.registration.recordWithClarificationTarget({...insert,receipt:altered.receipt})).toBe(false);
  expect([...f.rows]).toEqual(initial);
  expect((await f.run()).proposal).toMatchObject({status:"proposal",proposal:{target:f.old.target}});
  expect(f.writes()).toBe(1);
});
it("refuses an ACK that came before the pending question was created", async () => {
  const f=createFixture("text");
  const source=f.getPort("none");
  const ack=await source.readOriginalPrimaryDispatch(f.dispatch.dispatchRef);
  if(!ack) throw Error("expected fixture");
  const before=new Date(Date.parse(f.old.snapshot.pending.createdAt)-1).toISOString();
  const original=await readInactiveR4OriginalQuestionReceipt({async readOriginalPrimaryDispatch(){
    return {...ack,recordedAt:before};
  }},f.dispatch);
  if(original.status!=="receipt-confirmed") throw Error("canonical ACK clock required");
  expect(await f.registration.recordWithClarificationTarget({snapshot:f.old.snapshot,request:f.old.request,
    receipt:original.receipt,target:original.target})).toBe(false);
  expect(f.rows.size).toBe(0);
});
