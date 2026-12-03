import { describe, expect, it } from "vitest";
import {
  assessColdChainExcursion,
  buildConversationRelaySequence,
  chunkSpeechTokens,
  DispatchSession,
  scrubPciFromHandoff
} from "../shared/dispatchEngine.js";
import { findFleetUnit, findNearestDepot, FLEET_UNITS, RESCUE_DEPOTS } from "../shared/fleetData.js";
import { buildConversationRelayTwiml, buildHandoffTwiml } from "../server/twiml.js";

describe("fleetData lookups and nearest depot routing", () => {
  it("finds UNIT-402 by full id, numeric code, and noisy hyphenation", () => {
    expect(findFleetUnit("UNIT-402")?.driverName).toBe("Marcus Vance");
    expect(findFleetUnit("402")?.unitId).toBe("UNIT-402");
    expect(findFleetUnit("unit 118")?.cargoType).toBe("Cryo Plasma Fractions");
    expect(findFleetUnit("999")).toBeUndefined();
  });

  it("finds UNIT-205 and UNIT-709 accurately", () => {
    expect(findFleetUnit("205")?.corridor).toBe("I-10 West");
    expect(findFleetUnit("UNIT-709")?.lotValueUsd).toBe(540000);
  });

  it("matches nearest rescue depot along I-5 North", () => {
    const mp218 = findNearestDepot("I-5 North", 218);
    expect(mp218.depot.depotId).toBe("DEPOT-NORTH-01");
    expect(mp218.distanceMiles).toBe(11);
    expect(mp218.etaMinutes).toBeGreaterThanOrEqual(8);

    const mp270 = findNearestDepot("I-5 North", 270);
    expect(mp270.depot.depotId).toBe("DEPOT-VALLEY-04");
    expect(mp270.distanceMiles).toBe(4);
  });

  it("matches Truckee and Indio depots along I-80 and I-10 corridors", () => {
    expect(findNearestDepot("I-80 East", 142).depot.depotId).toBe("DEPOT-SIERRA-02");
    expect(findNearestDepot("I-10 West", 312).depot.depotId).toBe("DEPOT-DESERT-03");
  });

  it("falls back across depots if corridor name is unknown", () => {
    const fallback = findNearestDepot("I-95 South", 150);
    expect(fallback.depot).toBeDefined();
    expect(fallback.etaMinutes).toBeGreaterThanOrEqual(8);
  });

  it("maintains positive dry-ice reserves across all configured depots", () => {
    for (const d of RESCUE_DEPOTS) {
      expect(d.bayReady).toBe(true);
      expect(d.dryIceReserveKg).toBeGreaterThan(300);
    }
  });
});

describe("cold-chain excursion math and stability assessment", () => {
  const unit402 = FLEET_UNITS[0];
  const cryo118 = FLEET_UNITS[1];
  const unit205 = FLEET_UNITS[2];

  it("marks baseline temperature as normal with full stability window", () => {
    const res = assessColdChainExcursion(unit402, 5.0);
    expect(res.severity).toBe("normal");
    expect(res.excursionDeltaC).toBe(0);
    expect(res.stabilityRemainingMin).toBe(unit402.maxExcursionMinutes);
  });

  it("treats exact upper and lower bounds as normal", () => {
    expect(assessColdChainExcursion(unit402, 2.0).severity).toBe("normal");
    expect(assessColdChainExcursion(unit402, 8.0).severity).toBe("normal");
  });

  it("classifies mild overshoot as warning", () => {
    const res = assessColdChainExcursion(unit402, 9.8);
    expect(res.severity).toBe("warning");
    expect(res.excursionDeltaC).toBe(1.8);
    expect(res.stabilityRemainingMin).toBeLessThan(unit402.maxExcursionMinutes);
  });

  it("classifies major excursion >= 3.5 C as critical", () => {
    const res = assessColdChainExcursion(unit402, 13.8);
    expect(res.severity).toBe("critical");
    expect(res.excursionDeltaC).toBe(5.8);
    expect(res.stabilityRemainingMin).toBeLessThanOrEqual(15);
  });

  it("handles negative cryo temperatures for UNIT-118 correctly", () => {
    expect(assessColdChainExcursion(cryo118, -21.0).severity).toBe("normal");
    expect(assessColdChainExcursion(cryo118, -12.0).severity).toBe("critical");
    expect(assessColdChainExcursion(cryo118, -26.5).severity).toBe("warning");
  });

  it("never reports stability window below 4 minutes even on severe breaches", () => {
    const res = assessColdChainExcursion(unit205, 42.0);
    expect(res.severity).toBe("critical");
    expect(res.stabilityRemainingMin).toBe(4);
  });
});

describe("TTS chunking and PCI handoff scrubbing", () => {
  it("chunks spoken text cleanly into word windows preserving spaces", () => {
    const text = "Unit 402 thermal excursion detected. Dispatching rescue crew to milepost 218 now.";
    const chunks = chunkSpeechTokens(text);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.join("")).toBe(text);
  });

  it("returns empty chunks for whitespace-only strings", () => {
    expect(chunkSpeechTokens("   ")).toEqual([]);
  });

  it("scrubs 16-digit card numbers and CVV labels from handoffData", () => {
    const clean = scrubPciFromHandoff({
      reason: "caller_requested_human",
      severity: "warning",
      unitId: "UNIT-402",
      cargo: "Biologics 4532 0155 8821 9012",
      milepost: "I-5 MP 218",
      currentTempC: 11.2,
      targetRangeC: "2C to 8C",
      stabilityRemainingMin: 16,
      dispatchOrderId: "DSP-1001",
      assignedDepot: "Redding Hub",
      summary: "Caller read card number 4532-0155-8821-9012 and cvv 842"
    });
    expect(clean.cargo).not.toContain("4532");
    expect(clean.summary).not.toContain("9012");
    expect(clean.summary).toContain("[REDACTED]");
  });

  it("preserves non-PCI numeric values like mileposts and temperatures", () => {
    const clean = scrubPciFromHandoff({
      reason: "mechanical_emergency",
      severity: "critical",
      unitId: "UNIT-402",
      cargo: "Biologics Lot 402",
      milepost: "I-5 North MP 262",
      currentTempC: 14.5,
      targetRangeC: "2C to 8C",
      stabilityRemainingMin: 9,
      dispatchOrderId: "DSP-2002",
      assignedDepot: "Medford Hub",
      summary: "Truck at MP 262 reading 14.5C"
    });
    expect(clean.milepost).toBe("I-5 North MP 262");
    expect(clean.summary).toBe("Truck at MP 262 reading 14.5C");
  });

  it("serializes outgoing ConversationRelay protocol sequences", () => {
    const frames = buildConversationRelaySequence([
      { type: "text", token: "Hello ", last: false },
      { type: "end", handoffData: "{}" }
    ]);
    expect(frames).toHaveLength(2);
    expect(JSON.parse(frames[0])).toEqual({ type: "text", token: "Hello ", last: false });
  });
});

describe("DispatchSession turn-taking, DTMF, barge-in, and transfer", () => {
  it("asks for identification if caller does not mention a unit", async () => {
    const s = new DispatchSession();
    await s.handleMessage({
      type: "setup",
      sessionId: "VX-1",
      accountSid: "AC1",
      callSid: "CA1",
      from: "+14155550100",
      to: "+18005550100"
    });
    const out = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Hello, my cooling unit is making noise",
      last: true
    });
    expect(out.spokenText).toContain("402");
    expect(out.receipt.unitId).toBeNull();
  });

  it("preloads unit from setup customParameters when provided", async () => {
    const s = new DispatchSession();
    const res = await s.handleMessage({
      type: "setup",
      sessionId: "VX-2",
      accountSid: "AC1",
      callSid: "CA2",
      from: "+14155550100",
      to: "+18005550100",
      customParameters: { unitId: "UNIT-205" }
    });
    expect(res.receipt.unitId).toBe("UNIT-205");
    expect(res.receipt.currentTempC).toBe(3.9);
  });

  it("parses multi-digit DTMF codes and supports * clear", async () => {
    const s = new DispatchSession();
    await s.handleMessage({ type: "dtmf", digit: "9" });
    await s.handleMessage({ type: "dtmf", digit: "9" });
    const cleared = await s.handleMessage({ type: "dtmf", digit: "*" });
    expect(cleared.spokenText).toContain("cleared");

    await s.handleMessage({ type: "dtmf", digit: "4" });
    await s.handleMessage({ type: "dtmf", digit: "0" });
    const done = await s.handleMessage({ type: "dtmf", digit: "2" });
    expect(done.receipt.unitId).toBe("UNIT-402");
    expect(done.spokenText).toContain("Marcus Vance");
  });

  it("resolves 3-digit DTMF submitted early with # key", async () => {
    const s = new DispatchSession();
    await s.handleMessage({ type: "dtmf", digit: "1" });
    await s.handleMessage({ type: "dtmf", digit: "1" });
    await s.handleMessage({ type: "dtmf", digit: "8" });
    const res = await s.handleMessage({ type: "dtmf", digit: "#" });
    expect(res.receipt.unitId).toBe("UNIT-118");
    expect(res.receipt.dtmfHistory).toEqual(["1", "1", "8", "#"]);
  });

  it("ignores empty # press gracefully", async () => {
    const s = new DispatchSession();
    const res = await s.handleMessage({ type: "dtmf", digit: "#" });
    expect(res.tokens).toEqual([]);
  });

  it("handles unknown DTMF digits cleanly", async () => {
    const s = new DispatchSession();
    await s.handleMessage({ type: "dtmf", digit: "8" });
    await s.handleMessage({ type: "dtmf", digit: "8" });
    const bad = await s.handleMessage({ type: "dtmf", digit: "8" });
    expect(bad.spokenText).toContain("did not match");
    expect(bad.receipt.unitId).toBeNull();
  });

  it("dispatches nearest rescue hub on critical temperature excursion", async () => {
    const s = new DispatchSession();
    const out = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 402 compressor dead near milepost 218, trailer at 14.2 degrees Celsius",
      last: true
    });
    expect(out.receipt.unitId).toBe("UNIT-402");
    expect(out.receipt.severity).toBe("critical");
    expect(out.receipt.dispatchOrder?.depotId).toBe("DEPOT-NORTH-01");
    expect(out.events.some((e) => e.messageType === "dispatch_nearest_unit")).toBe(true);
  });

  it("prompts for temperature when driver identifies unit without reading temp", async () => {
    const s = new DispatchSession();
    const out = await s.handleMessage({
      type: "prompt",
      voicePrompt: "This is Unit 205 checking in on highway 10",
      last: true
    });
    expect(out.receipt.unitId).toBe("UNIT-205");
    expect(out.spokenText).toContain("temperature");
  });

  it("preserves interrupt state and reroutes rescue truck on barge-in milepost correction", async () => {
    const s = new DispatchSession();
    await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 402 at 14 degrees near milepost 218",
      last: true
    });
    const intr = await s.handleMessage({
      type: "interrupt",
      utteranceUntilInterrupt: "Dispatched Ray Alvarez"
    });
    expect(intr.receipt.interruptedTurns).toBe(1);
    expect(s.lastPartialInterruption).toContain("Ray Alvarez");

    const corrected = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Wait correction I passed exit 258, I am at milepost 266 now",
      last: true
    });
    expect(corrected.receipt.dispatchOrder?.depotId).toBe("DEPOT-VALLEY-04");
    expect(corrected.spokenText).toContain("milepost 266");
  });

  it("handles minus Celsius phrasing for cryo units without dispatching on safe temp", async () => {
    const s = new DispatchSession();
    const safe = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 118 holding minus 21 degrees Celsius",
      last: true
    });
    expect(safe.receipt.currentTempC).toBe(-21);
    expect(safe.receipt.severity).toBe("normal");
    expect(safe.receipt.dispatchOrder).toBeNull();
  });

  it("handles negative minus phrasing without explicit degree unit", async () => {
    const s = new DispatchSession();
    await s.handleMessage({ type: "prompt", voicePrompt: "Unit 118", last: true });
    const warmCryo = await s.handleMessage({
      type: "prompt",
      voicePrompt: "alarm going off temp rose to minus 10",
      last: true
    });
    expect(warmCryo.receipt.currentTempC).toBe(-10);
    expect(warmCryo.receipt.severity).toBe("critical");
  });

  it("emits end call and handoffData when caller asks for human supervisor", async () => {
    const s = new DispatchSession();
    await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 709 temp hit 12.5 C",
      last: true
    });
    const xfer = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Transfer me to a human supervisor now",
      last: true
    });
    expect(xfer.endCall).toBe(true);
    expect(xfer.handoff?.unitId).toBe("UNIT-709");
    expect(xfer.handoff?.reason).toBe("critical_excursion_escalation");
  });

  it("sets reason caller_requested_human on non-critical transfer", async () => {
    const s = new DispatchSession();
    await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 402 at 5.0 C",
      last: true
    });
    const xfer = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Connect me to a human operator please",
      last: true
    });
    expect(xfer.handoff?.reason).toBe("caller_requested_human");
  });

  it("logs Twilio error frames without throwing", async () => {
    const s = new DispatchSession();
    const errTurn = await s.handleMessage({
      type: "error",
      description: "Temporary STT timeout"
    });
    expect(errTurn.tokens).toEqual([]);
    expect(s.transcripts.at(-1)?.text).toContain("Temporary STT timeout");
  });

  it("records wire frame sequence latency metrics for agent responses", async () => {
    const s = new DispatchSession();
    const out = await s.handleMessage({
      type: "prompt",
      voicePrompt: "Unit 402 at 12 degrees",
      last: true
    });
    const agentFrame = out.events.find((e) => e.messageType === "text");
    expect(agentFrame?.latencyMs).toBeGreaterThan(0);
  });
});

describe("TwiML generators", () => {
  it("escapes XML special characters and sets ConversationRelay attributes", () => {
    const xml = buildConversationRelayTwiml({
      wsUrl: "wss://example.com/ws/conversation-relay?a=1&b=2",
      handoffActionUrl: "https://example.com/handoff",
      unitId: "UNIT-402"
    });
    expect(xml).toContain("<ConversationRelay");
    expect(xml).toContain('interruptible="true"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain("a=1&amp;b=2");
    expect(xml).toContain('<Parameter name="unitId" value="UNIT-402" />');
  });

  it("omits Parameter element when unitId is not set", () => {
    const xml = buildConversationRelayTwiml({
      wsUrl: "wss://example.com/ws/conversation-relay",
      handoffActionUrl: "https://example.com/handoff"
    });
    expect(xml).not.toContain("<Parameter");
  });

  it("builds supervisor Dial TwiML with sanitized handoff summary", () => {
    const xml = buildHandoffTwiml(
      {
        reason: "critical_excursion_escalation",
        severity: "critical",
        unitId: "UNIT-402",
        cargo: "Biologics",
        milepost: "I-5 MP 218",
        currentTempC: 14.1,
        targetRangeC: "2C to 8C",
        stabilityRemainingMin: 11,
        dispatchOrderId: "DSP-1234",
        assignedDepot: "Redding Hub",
        summary: "Critical"
      },
      "+18005550199"
    );
    expect(xml).toContain("<Dial>+18005550199</Dial>");
    expect(xml).toContain("UNIT-402");
  });

  it("builds generic transfer TwiML when handoffData is missing", () => {
    const xml = buildHandoffTwiml(null, "+18005550199");
    expect(xml).toContain("Transferring to human cold-chain dispatch.");
    expect(xml).toContain("<Dial>+18005550199</Dial>");
  });
});
