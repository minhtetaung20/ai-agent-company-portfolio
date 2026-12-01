import { APPROVAL_GATES, type ApprovalGate, type ApprovalRequest, type ApprovalResponse, type LogRecord } from "./types.ts";
import { ValidationError, validateRecord } from "./validate.ts";

export class ApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalError";
  }
}

// Checks permission only. It never publishes, spends, deletes, contacts anyone, or changes a system.
//
// Returns the approval_response only when every one of these is true, and throws ApprovalError otherwise:
// - requestId names exactly one approval_request (UUIDs are compared without regard to letter case, D-016);
// - that request's gate equals the gate argument, exactly;
// - that request's exactAction equals the exactAction argument, exactly (no trimming, no case folding);
// - one approval_response for that request comes after the request in the array, is dated no earlier than
//   the request, and has decision "approved".
//
// Only an approval_response can grant permission. A request is a question, and task events are never read
// for authority.
//
// What this does and does not establish: every record must pass validateRecord, and the relationships above
// are checked, so malformed records and authorization mismatches fail closed. It does not establish where
// the array came from. A record with decidedBy "owner" is only a well-formed record, not proof that the
// owner wrote it. Callers should normally pass readAll output, or an equivalently store-validated sequence,
// because the store also enforces the rest of the log chain (such as duplicate identities).
export function assertApproved(
  records: readonly LogRecord[],
  check: { requestId: string; gate: ApprovalGate; exactAction: string },
): ApprovalResponse {
  if (!Array.isArray(records)) {
    throw new ApprovalError("records must be an array");
  }
  if (typeof check !== "object" || check === null) {
    throw new ApprovalError("check must name a requestId, gate, and exactAction");
  }
  const { requestId, gate, exactAction } = check;
  if (typeof requestId !== "string" || requestId.length === 0) {
    throw new ApprovalError("requestId must be a non-empty string");
  }
  if (typeof gate !== "string" || !(APPROVAL_GATES as readonly string[]).includes(gate)) {
    throw new ApprovalError(`gate ${String(gate)} is not an approval gate`);
  }
  if (typeof exactAction !== "string" || exactAction.length === 0) {
    throw new ApprovalError("exactAction must be a non-empty string");
  }

  const wanted = requestId.toLowerCase();
  let request: ApprovalRequest | undefined;
  let response: ApprovalResponse | undefined;
  for (const [index, raw] of records.entries()) {
    const position = index + 1;
    let record: LogRecord;
    try {
      record = validateRecord(raw);
    } catch (error) {
      const reason = error instanceof ValidationError ? error.message : "invalid record";
      throw new ApprovalError(`record ${position} is not a valid log record: ${reason}`);
    }
    if (record.recordType === "approval_request" && record.requestId.toLowerCase() === wanted) {
      if (request !== undefined) {
        throw new ApprovalError(`requestId ${requestId} names more than one approval_request`);
      }
      request = record;
    } else if (record.recordType === "approval_response" && record.requestId.toLowerCase() === wanted) {
      if (request === undefined) {
        throw new ApprovalError(`record ${position} answers requestId ${requestId} before its approval_request`);
      }
      if (response !== undefined) {
        throw new ApprovalError(`requestId ${requestId} has more than one approval_response`);
      }
      response = record;
    }
  }

  if (request === undefined) {
    throw new ApprovalError(`requestId ${requestId} names no approval_request`);
  }
  if (request.gate !== gate) {
    throw new ApprovalError(`requestId ${requestId} was requested for gate ${request.gate}, not ${gate}`);
  }
  if (request.exactAction !== exactAction) {
    throw new ApprovalError(`requestId ${requestId} was requested for a different exactAction`);
  }
  if (response === undefined) {
    throw new ApprovalError(`requestId ${requestId} has no approval_response yet`);
  }
  // Same comparison as company/src/store.ts:responseProblem. Array order alone is not enough.
  if (Date.parse(response.time) < Date.parse(request.time)) {
    throw new ApprovalError(
      `response time ${response.time} is earlier than request time ${request.time}`,
    );
  }
  if (response.decision !== "approved") {
    throw new ApprovalError(`requestId ${requestId} was ${response.decision}, not approved`);
  }
  return response;
}
