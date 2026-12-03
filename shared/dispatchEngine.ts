import { findFleetUnit, findNearestDepot, FleetUnit } from "./fleetData.js";
import type {
  DispatchOrder,
  HandoffPayload,
  IncidentReceipt,
  IncomingRelayMessage,
  OutgoingRelayMessage,
  TranscriptEntry,
  WireFrameEvent
} from "./protocol.js";

export interface LlmConfig {
  provider: "deterministic" | "openai" | "anthropic" | "gemini";
  apiKey?: string;
  model?: string;
}

export interface TurnOutput {
  spokenText: string;
  tokens: string[];
  endCall: boolean;
  handoff: HandoffPayload | null;
  events: WireFrameEvent[];
  receipt: IncidentReceipt;
}

const PCI_PATTERN = /\b(?:\d[ -]*?){13,19}\b|\bcvv\b|\bcard\s*number\b|\bsecurity\s*code\b/gi;

export function scrubPciFromHandoff(raw: HandoffPayload): HandoffPayload {
  const sanitizeStr = (v: string | null): string | null =>
    v === null ? null : v.replace(PCI_PATTERN, "[REDACTED]");
  return {
    ...raw,
    cargo: sanitizeStr(raw.cargo),
    milepost: sanitizeStr(raw.milepost),
    summary: raw.summary.replace(PCI_PATTERN, "[REDACTED]")
  };
}

export interface ExcursionAssessment {
  severity: "normal" | "warning" | "critical";
  excursionDeltaC: number;
  stabilityRemainingMin: number;
  action: string;
}

export function assessColdChainExcursion(unit: FleetUnit, tempC: number): ExcursionAssessment {
  const deltaAbove = tempC > unit.targetMaxC ? Number((tempC - unit.targetMaxC).toFixed(1)) : 0;
  const deltaBelow = tempC < unit.targetMinC ? Number((unit.targetMinC - tempC).toFixed(1)) : 0;
  const delta = Math.max(deltaAbove, deltaBelow);

  if (delta === 0) {
    return {
      severity: "normal",
      excursionDeltaC: 0,
      stabilityRemainingMin: unit.maxExcursionMinutes,
      action: "Keep reefer compressor sealed and verify telemetry again in 15 minutes."
    };
  }

  const decayRate = 1 + delta * 0.65;
  const remaining = Math.max(4, Math.round(unit.maxExcursionMinutes / decayRate));
  if (delta >= 3.5 || remaining <= 15) {
    return {
      severity: "critical",
      excursionDeltaC: delta,
      stabilityRemainingMin: remaining,
      action:
        "Critical thermal breach. Pull over safely, seal bulkhead doors, deploy dry ice blanket, and accept rescue intercept."
    };
  }

  return {
    severity: "warning",
    excursionDeltaC: delta,
    stabilityRemainingMin: remaining,
    action: "Warning excursion. Check evaporator fan breaker and hold speed while rescue unit stages ahead."
  };
}

export function chunkSpeechTokens(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const sentences = trimmed.split(/(?<=[.!?])\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (const s of sentences) {
    const words = s.split(/\s+/);
    for (let i = 0; i < words.length; i += 5) {
      const slice = words.slice(i, i + 5).join(" ");
      const needsTrailingSpace = i + 5 < words.length || s !== sentences[sentences.length - 1];
      chunks.push(needsTrailingSpace ? `${slice} ` : slice);
    }
  }
  return chunks;
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export class DispatchSession {
  public sessionId = "sim-session";
  public callSid = "CA-SIM-LOCAL";
  public from = "+14155550142";
  public to = "+18005550100";
  public unit: FleetUnit | null = null;
  public currentTempC: number | null = null;
  public milepostOverride: number | null = null;
  public dtmfBuffer = "";
  public dtmfHistory: string[] = [];
  public interruptedTurns = 0;
  public dispatchOrder: DispatchOrder | null = null;
  public handoff: HandoffPayload | null = null;
  public transcripts: TranscriptEntry[] = [];
  public wireEvents: WireFrameEvent[] = [];
  public lastPartialInterruption = "";
  public activeAgentSpeech = "";

  private seq = 0;
  private llm: LlmConfig;

  constructor(llm: LlmConfig = { provider: "deterministic" }) {
    this.llm = llm;
  }

  private pushWire(
    direction: WireFrameEvent["direction"],
    messageType: string,
    payload: Record<string, unknown>,
    latencyMs?: number
  ): WireFrameEvent {
    const evt: WireFrameEvent = {
      id: `${++this.seq}-${makeId("wire")}`,
      ts: nowIso(),
      direction,
      messageType,
      payload,
      latencyMs
    };
    this.wireEvents = [...this.wireEvents.slice(-80), evt];
    return evt;
  }

  private pushTranscript(role: TranscriptEntry["role"], text: string, extra?: Partial<TranscriptEntry>): void {
    this.transcripts = [
      ...this.transcripts,
      {
        id: makeId("tr"),
        ts: nowIso(),
        role,
        text,
        ...extra
      }
    ];
  }

  public getReceipt(): IncidentReceipt {
    const assessment =
      this.unit && this.currentTempC !== null
        ? assessColdChainExcursion(this.unit, this.currentTempC)
        : null;
    const mp =
      this.milepostOverride ?? (this.unit ? this.unit.lastMilepost : null);
    return {
      callSid: this.callSid,
      sessionId: this.sessionId,
      from: this.from,
      unitId: this.unit?.unitId ?? null,
      cargo: this.unit?.cargoType ?? null,
      currentTempC: this.currentTempC,
      targetMinC: this.unit?.targetMinC ?? null,
      targetMaxC: this.unit?.targetMaxC ?? null,
      excursionDeltaC: assessment?.excursionDeltaC ?? null,
      stabilityRemainingMin: assessment?.stabilityRemainingMin ?? null,
      severity: assessment?.severity ?? "normal",
      recommendedAction:
        assessment?.action ??
        "Identify truck unit ID or dial 3 digits followed by # to run cold-chain triage.",
      dispatchOrder: this.dispatchOrder,
      handoff: this.handoff,
      interruptedTurns: this.interruptedTurns,
      dtmfHistory: [...this.dtmfHistory],
      updatedAt: nowIso()
    };
  }

  public async handleMessage(msg: IncomingRelayMessage): Promise<TurnOutput> {
    const t0 = Date.now();
    const turnEvents: WireFrameEvent[] = [];

    turnEvents.push(
      this.pushWire("twilio->server", msg.type, msg as unknown as Record<string, unknown>)
    );

    if (msg.type === "setup") {
      this.sessionId = msg.sessionId;
      this.callSid = msg.callSid;
      this.from = msg.from;
      this.to = msg.to;
      const presetUnit = msg.customParameters?.unitId;
      if (presetUnit) {
        const found = findFleetUnit(presetUnit);
        if (found) {
          this.unit = found;
          this.currentTempC = found.baselineTempC;
        }
      }
      this.pushTranscript(
        "system",
        `ConversationRelay connected (${msg.callSid}) from ${msg.from}`
      );
      return {
        spokenText: "",
        tokens: [],
        endCall: false,
        handoff: null,
        events: turnEvents,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "error") {
      this.pushTranscript("system", `Twilio relay error: ${msg.description}`);
      return {
        spokenText: "",
        tokens: [],
        endCall: false,
        handoff: null,
        events: turnEvents,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "interrupt") {
      this.interruptedTurns += 1;
      this.lastPartialInterruption = msg.utteranceUntilInterrupt;
      const truncated = msg.utteranceUntilInterrupt.trim();
      this.pushTranscript(
        "system",
        `Barge-in captured after "${truncated || "(immediate)"}" — active TTS stream aborted`,
        { interrupted: true }
      );
      this.activeAgentSpeech = "";
      return {
        spokenText: "",
        tokens: [],
        endCall: false,
        handoff: null,
        events: turnEvents,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "dtmf") {
      this.dtmfHistory.push(msg.digit);
      if (msg.digit === "*") {
        this.dtmfBuffer = "";
        const spoken = "Keypad buffer cleared. Dial your 3-digit unit number followed by pound.";
        const tokens = chunkSpeechTokens(spoken);
        this.pushTranscript("agent", spoken);
        return {
          spokenText: spoken,
          tokens,
          endCall: false,
          handoff: null,
          events: turnEvents,
          receipt: this.getReceipt()
        };
      }

      if (msg.digit !== "#") {
        this.dtmfBuffer += msg.digit;
        if (this.dtmfBuffer.length < 3) {
          return {
            spokenText: "",
            tokens: [],
            endCall: false,
            handoff: null,
            events: turnEvents,
            receipt: this.getReceipt()
          };
        }
      }

      const code = this.dtmfBuffer.replace(/\D/g, "");
      this.dtmfBuffer = "";
      if (!code) {
        return {
          spokenText: "",
          tokens: [],
          endCall: false,
          handoff: null,
          events: turnEvents,
          receipt: this.getReceipt()
        };
      }

      const matched = findFleetUnit(code);
      if (!matched) {
        const spoken = `Keypad code ${code} did not match an active truck unit. Try 4 0 2 pound or state your unit number.`;
        const tokens = chunkSpeechTokens(spoken);
        this.pushTranscript("agent", spoken);
        return {
          spokenText: spoken,
          tokens,
          endCall: false,
          handoff: null,
          events: turnEvents,
          receipt: this.getReceipt()
        };
      }

      this.unit = matched;
      if (this.currentTempC === null) {
        this.currentTempC = matched.baselineTempC;
      }
      turnEvents.push(
        this.pushWire("tool->engine", "lookup_fleet_unit", {
          source: "dtmf",
          unitId: matched.unitId,
          cargo: matched.cargoType,
          corridor: matched.corridor,
          milepost: matched.lastMilepost
        })
      );
      this.pushTranscript(
        "caller",
        `[DTMF ${code}#] Selected ${matched.unitId}`,
        { toolName: "lookup_fleet_unit" }
      );
      const spoken = `Locked ${matched.unitId} for ${matched.driverName} on ${matched.corridor} carrying ${matched.cargoType}. Target range is ${matched.targetMinC} to ${matched.targetMaxC} degrees Celsius. Read your current trailer temperature or issue description.`;
      const tokens = chunkSpeechTokens(spoken);
      this.pushTranscript("agent", spoken);
      turnEvents.push(
        this.pushWire(
          "server->twilio",
          "text",
          { type: "text", token: spoken, last: true },
          Date.now() - t0
        )
      );
      return {
        spokenText: spoken,
        tokens,
        endCall: false,
        handoff: null,
        events: turnEvents,
        receipt: this.getReceipt()
      };
    }

    // msg.type === "prompt"
    const promptText = msg.voicePrompt.trim();
    this.pushTranscript("caller", promptText);

    const outcome = await this.reasonOverPrompt(promptText, turnEvents);
    const latency = Math.max(12, Date.now() - t0);
    const tokens = chunkSpeechTokens(outcome.spokenText);
    this.activeAgentSpeech = outcome.spokenText;
    this.pushTranscript("agent", outcome.spokenText);

    turnEvents.push(
      this.pushWire(
        "server->twilio",
        "text",
        { type: "text", token: outcome.spokenText, last: true },
        latency
      )
    );

    if (outcome.endCall && outcome.handoff) {
      const cleanHandoff = scrubPciFromHandoff(outcome.handoff);
      this.handoff = cleanHandoff;
      turnEvents.push(
        this.pushWire("server->twilio", "end", {
          type: "end",
          handoffData: JSON.stringify(cleanHandoff)
        })
      );
    }

    return {
      spokenText: outcome.spokenText,
      tokens,
      endCall: outcome.endCall,
      handoff: this.handoff,
      events: turnEvents,
      receipt: this.getReceipt()
    };
  }

  private async reasonOverPrompt(
    prompt: string,
    turnEvents: WireFrameEvent[]
  ): Promise<{ spokenText: string; endCall: boolean; handoff: HandoffPayload | null }> {
    const low = prompt.toLowerCase();

    // 1. Parse explicit unit mention if any
    const unitMatch = prompt.match(/(?:unit[- ]?|truck[- ]?|#?)(\d{3})\b/i);
    if (unitMatch) {
      const found = findFleetUnit(unitMatch[1]);
      if (found) {
        const changedUnit = this.unit?.unitId !== found.unitId;
        this.unit = found;
        if (changedUnit) {
          this.dispatchOrder = null;
          this.currentTempC = found.baselineTempC;
        }
        turnEvents.push(
          this.pushWire("tool->engine", "lookup_fleet_unit", {
            unitId: found.unitId,
            driver: found.driverName,
            corridor: found.corridor,
            defaultMilepost: found.lastMilepost,
            targetRangeC: `${found.targetMinC}..${found.targetMaxC}`
          })
        );
      }
    }

    // 2. Parse milepost update / correction (supports barge-in corrections)
    const mileMatch = prompt.match(/mile(?:post| marker)?\s*(\d{2,4})/i);
    if (mileMatch) {
      this.milepostOverride = Number(mileMatch[1]);
      if (this.dispatchOrder && this.unit) {
        const nearest = findNearestDepot(this.unit.corridor, this.milepostOverride);
        this.dispatchOrder = {
          ...this.dispatchOrder,
          milepost: `${this.unit.corridor} MP ${this.milepostOverride}`,
          depotId: nearest.depot.depotId,
          depotName: nearest.depot.name,
          mechanicLead: nearest.depot.mechanicLead,
          distanceMiles: nearest.distanceMiles,
          etaMinutes: nearest.etaMinutes
        };
        turnEvents.push(
          this.pushWire("tool->engine", "reroute_rescue_unit", {
            unitId: this.unit.unitId,
            correctedMilepost: this.milepostOverride,
            depot: nearest.depot.name,
            etaMinutes: nearest.etaMinutes
          })
        );
      }
    }

    // 3. Parse temperature reading (e.g., "14 degrees", "13.5 C", "minus 21 degrees Celsius")
    const tempMatch = prompt.match(/(?:(minus|negative)\s+)?(-?\d+(?:\.\d+)?)\s*(?:degrees|deg|°|c\b|celsius)/i);
    if (tempMatch) {
      const val = Number(tempMatch[2]);
      this.currentTempC = tempMatch[1] && val > 0 ? -val : val;
    } else if (/(?:minus|negative)\s+(\d+(?:\.\d+)?)/i.test(low)) {
      const m = low.match(/(?:minus|negative)\s+(\d+(?:\.\d+)?)/i);
      if (m) this.currentTempC = -Number(m[1]);
    }

    // 4. Detect human transfer / escalation intent
    const wantsTransfer =
      /\b(supervisor|human|operator|transfer|connect me|patch me|escalate|talk to (?:a )?person)\b/i.test(
        low
      );
    if (wantsTransfer) {
      const assessment =
        this.unit && this.currentTempC !== null
          ? assessColdChainExcursion(this.unit, this.currentTempC)
          : null;
      const mp = this.milepostOverride ?? this.unit?.lastMilepost ?? null;
      const handoff: HandoffPayload = {
        reason:
          assessment?.severity === "critical"
            ? "critical_excursion_escalation"
            : "caller_requested_human",
        severity: assessment?.severity ?? "warning",
        unitId: this.unit?.unitId ?? null,
        cargo: this.unit?.cargoType ?? null,
        milepost: this.unit && mp !== null ? `${this.unit.corridor} MP ${mp}` : null,
        currentTempC: this.currentTempC,
        targetRangeC: this.unit ? `${this.unit.targetMinC}C to ${this.unit.targetMaxC}C` : null,
        stabilityRemainingMin: assessment?.stabilityRemainingMin ?? null,
        dispatchOrderId: this.dispatchOrder?.orderId ?? null,
        assignedDepot: this.dispatchOrder?.depotName ?? null,
        summary: `Caller requested warm transfer. ${this.unit ? `${this.unit.unitId} (${this.unit.cargoType})` : "Unassigned unit"}${this.currentTempC !== null ? ` reading ${this.currentTempC}C` : ""}.`
      };
      return {
        spokenText: `Connecting you to senior cold-chain supervisor now with ${this.unit ? this.unit.unitId : "your call"} telemetry attached.`,
        endCall: true,
        handoff
      };
    }

    // 5. Handle barge-in correction smoothly without repeating already-spoken preamble
    if (
      this.unit &&
      mileMatch &&
      /\b(wait|actually|sorry|wrong|correction|no,|change)\b/i.test(low)
    ) {
      const mp = this.milepostOverride!;
      const nearest = findNearestDepot(this.unit.corridor, mp);
      this.dispatchOrder = {
        orderId: this.dispatchOrder?.orderId ?? makeId("DSP").toUpperCase(),
        unitId: this.unit.unitId,
        driverName: this.unit.driverName,
        depotId: nearest.depot.depotId,
        depotName: nearest.depot.name,
        mechanicLead: nearest.depot.mechanicLead,
        etaMinutes: nearest.etaMinutes,
        distanceMiles: nearest.distanceMiles,
        milepost: `${this.unit.corridor} MP ${mp}`,
        issueType: "Updated Milepost Intercept",
        createdAt: nowIso()
      };
      return {
        spokenText: `Updated to ${this.unit.corridor} milepost ${mp}. Redirected ${nearest.depot.mechanicLead} from ${nearest.depot.name}, now ${nearest.distanceMiles} miles away, ETA ${nearest.etaMinutes} minutes.`,
        endCall: false,
        handoff: null
      };
    }

    // 6. Optional BYO-LLM refinement when API key is configured
    if (this.llm.provider !== "deterministic" && this.llm.apiKey) {
      const llmReply = await this.tryExternalLlm(prompt);
      if (llmReply) {
        return { spokenText: llmReply, endCall: false, handoff: null };
      }
    }

    // 7. Full deterministic triage & rescue dispatch workflow
    if (!this.unit) {
      return {
        spokenText:
          "DispatchPulse active. Say your unit number such as Unit 402, or key your 3-digit unit ID followed by pound on your keypad.",
        endCall: false,
        handoff: null
      };
    }

    const activeMp = this.milepostOverride ?? this.unit.lastMilepost;
    if (this.currentTempC !== null && (tempMatch || /alarm|spike|fault|compressor|overheat|warm|broken|reefer/i.test(low))) {
      const assessment = assessColdChainExcursion(this.unit, this.currentTempC);
      turnEvents.push(
        this.pushWire("tool->engine", "assess_cold_chain_excursion", {
          unitId: this.unit.unitId,
          tempC: this.currentTempC,
          targetRangeC: [this.unit.targetMinC, this.unit.targetMaxC],
          severity: assessment.severity,
          stabilityRemainingMin: assessment.stabilityRemainingMin
        })
      );

      if (assessment.severity !== "normal") {
        const nearest = findNearestDepot(this.unit.corridor, activeMp);
        const order: DispatchOrder = {
          orderId: this.dispatchOrder?.orderId ?? `DSP-${Math.floor(1000 + Math.random() * 9000)}`,
          unitId: this.unit.unitId,
          driverName: this.unit.driverName,
          depotId: nearest.depot.depotId,
          depotName: nearest.depot.name,
          mechanicLead: nearest.depot.mechanicLead,
          etaMinutes: nearest.etaMinutes,
          distanceMiles: nearest.distanceMiles,
          milepost: `${this.unit.corridor} MP ${activeMp}`,
          issueType: assessment.severity === "critical" ? "Critical Thermal Excursion" : "Reefer Fault Warning",
          createdAt: nowIso()
        };
        this.dispatchOrder = order;
        turnEvents.push(
          this.pushWire("tool->engine", "dispatch_nearest_unit", {
            orderId: order.orderId,
            depotName: order.depotName,
            mechanicLead: order.mechanicLead,
            etaMinutes: order.etaMinutes,
            milepost: order.milepost
          })
        );

        return {
          spokenText: `${this.unit.unitId} ${assessment.severity} excursion at ${this.currentTempC} degrees Celsius. Stability window is ${assessment.stabilityRemainingMin} minutes for ${this.unit.cargoType}. Dispatched ${order.mechanicLead} from ${order.depotName} to ${order.milepost}, ETA ${order.etaMinutes} minutes. Seal bulkhead doors now, or say transfer if you need a human supervisor.`,
          endCall: false,
          handoff: null
        };
      }

      return {
        spokenText: `${this.unit.unitId} at ${this.currentTempC} degrees Celsius is within the ${this.unit.targetMinC} to ${this.unit.targetMaxC} degree safe band. No rescue truck needed. Say your milepost if you want an inspection bay staged.`,
        endCall: false,
        handoff: null
      };
    }

    return {
      spokenText: `${this.unit.unitId} confirmed on ${this.unit.corridor} near milepost ${activeMp}, carrying ${this.unit.cargoType}. Tell me the current trailer temperature in Celsius or describe the reefer fault.`,
      endCall: false,
      handoff: null
    };
  }

  private async tryExternalLlm(prompt: string): Promise<string | null> {
    const context = JSON.stringify(this.getReceipt());
    const sys =
      "You are DispatchPulse, a concise cold-chain truck emergency voice agent. Respond in 1-2 short spoken sentences suitable for TTS, referencing exact unit telemetry.";
    try {
      if (this.llm.provider === "openai" && this.llm.apiKey) {
        const res = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.llm.apiKey}`
          },
          body: JSON.stringify({
            model: this.llm.model || "gpt-4o-mini",
            max_tokens: 140,
            messages: [
              { role: "system", content: `${sys}\nTelemetry: ${context}` },
              { role: "user", content: prompt }
            ]
          })
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return json.choices?.[0]?.message?.content?.trim() || null;
      }

      if (this.llm.provider === "gemini" && this.llm.apiKey) {
        const model = this.llm.model || "gemini-2.5-flash";
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(this.llm.apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  role: "user",
                  parts: [{ text: `${sys}\nTelemetry: ${context}\nCaller: ${prompt}` }]
                }
              ]
            })
          }
        );
        if (!res.ok) return null;
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
      }

      if (this.llm.provider === "anthropic" && this.llm.apiKey) {
        const res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": this.llm.apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: this.llm.model || "claude-3-5-haiku-latest",
            max_tokens: 140,
            system: `${sys}\nTelemetry: ${context}`,
            messages: [{ role: "user", content: prompt }]
          })
        });
        if (!res.ok) return null;
        const json = (await res.json()) as {
          content?: Array<{ text?: string }>;
        };
        return json.content?.[0]?.text?.trim() || null;
      }
    } catch {
      return null;
    }
    return null;
  }
}

export function buildConversationRelaySequence(messages: OutgoingRelayMessage[]): string[] {
  return messages.map((m) => JSON.stringify(m));
}
