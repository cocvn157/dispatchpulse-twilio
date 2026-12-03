export type RelayRole = "caller" | "agent" | "system";

export interface RelaySetupMessage {
  type: "setup";
  sessionId: string;
  accountSid: string;
  parentCallSid?: string;
  callSid: string;
  from: string;
  to: string;
  customParameters?: Record<string, string>;
}

export interface RelayPromptMessage {
  type: "prompt";
  voicePrompt: string;
  lang?: string;
  last: boolean;
}

export interface RelayInterruptMessage {
  type: "interrupt";
  utteranceUntilInterrupt: string;
}

export interface RelayDtmfMessage {
  type: "dtmf";
  digit: string;
}

export interface RelayErrorMessage {
  type: "error";
  description: string;
}

export type IncomingRelayMessage =
  | RelaySetupMessage
  | RelayPromptMessage
  | RelayInterruptMessage
  | RelayDtmfMessage
  | RelayErrorMessage;

export interface OutgoingTextMessage {
  type: "text";
  token: string;
  last: boolean;
}

export interface OutgoingEndMessage {
  type: "end";
  handoffData?: string;
}

export type OutgoingRelayMessage = OutgoingTextMessage | OutgoingEndMessage;

export interface HandoffPayload {
  reason: "critical_excursion_escalation" | "caller_requested_human" | "mechanical_emergency";
  severity: "normal" | "warning" | "critical";
  unitId: string | null;
  cargo: string | null;
  milepost: string | null;
  currentTempC: number | null;
  targetRangeC: string | null;
  stabilityRemainingMin: number | null;
  dispatchOrderId: string | null;
  assignedDepot: string | null;
  summary: string;
}

export interface WireFrameEvent {
  id: string;
  ts: string;
  direction: "twilio->server" | "server->twilio" | "tool->engine";
  messageType: string;
  payload: Record<string, unknown>;
  latencyMs?: number;
}

export interface TranscriptEntry {
  id: string;
  ts: string;
  role: RelayRole;
  text: string;
  interrupted?: boolean;
  toolName?: string;
}

export interface DispatchOrder {
  orderId: string;
  unitId: string;
  driverName: string;
  depotId: string;
  depotName: string;
  mechanicLead: string;
  etaMinutes: number;
  distanceMiles: number;
  milepost: string;
  issueType: string;
  createdAt: string;
}

export interface IncidentReceipt {
  callSid: string;
  sessionId: string;
  from: string;
  unitId: string | null;
  cargo: string | null;
  currentTempC: number | null;
  targetMinC: number | null;
  targetMaxC: number | null;
  excursionDeltaC: number | null;
  stabilityRemainingMin: number | null;
  severity: "normal" | "warning" | "critical";
  recommendedAction: string;
  dispatchOrder: DispatchOrder | null;
  handoff: HandoffPayload | null;
  interruptedTurns: number;
  dtmfHistory: string[];
  updatedAt: string;
}
