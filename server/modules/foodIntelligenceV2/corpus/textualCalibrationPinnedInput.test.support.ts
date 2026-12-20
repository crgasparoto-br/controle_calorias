import { createHash } from "node:crypto";
import { assertExactCalibrationMembers, type CalibrationPartitionMember } from "./calibrationMembership.test.support";
import type { Expected, TextualCohort } from "./textualReplay.test.support";

type Member = CalibrationPartitionMember & {
  text: string;
  expected: Expected;
  regressionClass: "brand" | "negation" | "variant" | "other";
};
export type CalibrationOnlyPacket = {
  split: "calibration";
  corpusVersion: string;
  sourceRevision: string;
  reviewReceiptId: string;
  cases: readonly Member[];
};
export type TrustedCalibrationPins = {
  corpusVersion: string;
  sourceRevision: string;
  reviewReceiptId: string;
  packetSha256: string;
  calibrationMembers: readonly CalibrationPartitionMember[];
};

const revision = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const regressionClasses = new Set(["brand", "negation", "variant", "other"]);
const canonicalId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value;

function memberPayload(row: Member) {
  if (!row || !canonicalId(row.caseId) || !Array.isArray(row.semanticGroups) ||
      row.semanticGroups.some(group => !canonicalId(group)) ||
      new Set(row.semanticGroups).size !== row.semanticGroups.length ||
      typeof row.text !== "string" || !row.text.trim() ||
      !regressionClasses.has(row.regressionClass)) {
    throw new Error("textual intake: invalid case structure");
  }
  if (!row.expected || (row.expected.kind !== "abstain" &&
      (row.expected.kind !== "resolved" || !canonicalId(row.expected.identity)))) {
    throw new Error("textual intake: invalid expected decision");
  }
  return {
    caseId: row.caseId,
    semanticGroups: [...row.semanticGroups].sort(),
    text: row.text,
    expected: row.expected.kind === "resolved" ?
      {kind:"resolved",identity:row.expected.identity} : {kind:"abstain"},
    regressionClass: row.regressionClass,
  };
}

/** An independently authorized caller must obtain the pins from existing
 * review custody. A matching digest authenticates bytes against those pins;
 * this module does not verify a reviewer or authorize an empirical campaign. */
export function textualCalibrationPacketSha256(packet: CalibrationOnlyPacket) {
  const cases = packet.cases.map(memberPayload).sort((a,b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0);
  if (new Set(cases.map(row => row.caseId)).size !== cases.length) {
    throw new Error("textual intake: duplicate case");
  }
  return createHash("sha256").update(JSON.stringify({
    split: packet.split, corpusVersion: packet.corpusVersion,
    sourceRevision: packet.sourceRevision, reviewReceiptId:packet.reviewReceiptId,cases,
  })).digest("hex");
}

export function admitPinnedTextualCalibration(
  packet: CalibrationOnlyPacket, pins: TrustedCalibrationPins,
): TextualCohort {
  if (packet.split!=="calibration" || !pins.corpusVersion.trim() ||
      !revision.test(pins.sourceRevision) || !pins.reviewReceiptId.trim() ||
      !digest.test(pins.packetSha256) || packet.sourceRevision!==pins.sourceRevision ||
      packet.corpusVersion!==pins.corpusVersion || packet.reviewReceiptId!==pins.reviewReceiptId) {
    throw new Error("textual intake: calibration provenance mismatch");
  }
  assertExactCalibrationMembers(pins.calibrationMembers, packet.cases);
  if (!packet.cases.length || new Set(packet.cases.map(c=>c.caseId)).size!==packet.cases.length ||
      textualCalibrationPacketSha256(packet)!==pins.packetSha256) {
    throw new Error("textual intake: membership or packet digest mismatch");
  }
  return {split:"calibration",revision:pins.packetSha256,cases:packet.cases.map(c=>({
    caseId:c.caseId,text:c.text,expected:{...c.expected},regressionClass:c.regressionClass,
  }))};
}
