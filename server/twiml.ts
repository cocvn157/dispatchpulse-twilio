import type { HandoffPayload } from "../shared/protocol.js";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export interface TwimlRelayOptions {
  wsUrl: string;
  handoffActionUrl: string;
  welcomeGreeting?: string;
  language?: string;
  unitId?: string;
}

export function buildConversationRelayTwiml(opts: TwimlRelayOptions): string {
  const greeting =
    opts.welcomeGreeting ||
    "DispatchPulse cold-chain emergency desk. State your truck unit number or dial 3 digits followed by pound.";
  const lang = opts.language || "en-US";
  const paramXml = opts.unitId
    ? `\n      <Parameter name="unitId" value="${escapeXml(opts.unitId)}" />`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(opts.handoffActionUrl)}">
    <ConversationRelay url="${escapeXml(opts.wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" ttsProvider="Google" transcriptionProvider="Deepgram" language="${escapeXml(lang)}" interruptible="true" dtmfDetection="true">${paramXml}
    </ConversationRelay>
  </Connect>
</Response>`;
}

export function buildHandoffTwiml(
  handoff: HandoffPayload | null,
  fallbackNumber: string
): string {
  const dialNumber = escapeXml(fallbackNumber);
  if (!handoff) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Transferring to human cold-chain dispatch.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
  }

  const unitLabel = escapeXml(handoff.unitId || "unassigned unit");
  const tempClause =
    handoff.currentTempC !== null ? ` at ${handoff.currentTempC} degrees Celsius` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Escalating ${unitLabel}${tempClause} to senior dispatch supervisor.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
}
