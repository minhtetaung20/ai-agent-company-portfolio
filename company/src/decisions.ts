import { append, StoreError } from "./store.ts";
import { type ApprovalResponse } from "./types.ts";
import { validateRecord, ValidationError } from "./validate.ts";

const CLOSED_TASK = "a second approval of a completed or decided task is rejected";

export class DecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionError";
  }
}

export type OwnerDecisionInput = {
  responseId: string;
  time: string;
  requestId: string;
  decision: "approved" | "rejected";
  note?: string;
};

export function recordOwnerDecision(filePath: string, input: OwnerDecisionInput): ApprovalResponse {
  const candidate: {
    recordType: "approval_response";
    responseId: string;
    time: string;
    requestId: string;
    decision: OwnerDecisionInput["decision"];
    decidedBy: "owner";
    note?: string;
  } = {
    recordType: "approval_response",
    responseId: input.responseId,
    time: input.time,
    requestId: input.requestId,
    decision: input.decision,
    decidedBy: "owner",
  };
  if (input.note !== undefined) {
    candidate.note = input.note;
  }
  const validated = validateRecord(candidate);
  if (validated.recordType !== "approval_response") {
    throw new ValidationError("recordType", "recordType is missing or unknown");
  }
  try {
    append(validated, filePath);
  } catch (error) {
    if (error instanceof StoreError && error.message.includes(CLOSED_TASK)) {
      throw new DecisionError(CLOSED_TASK);
    }
    throw error;
  }
  return validated;
}
