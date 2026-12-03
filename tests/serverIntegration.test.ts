import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { DispatchServerHandle, startDispatchServer } from "../server/index.js";

describe("Live HTTP & Twilio ConversationRelay WebSocket server integration", () => {
  let srv: DispatchServerHandle;

  beforeAll(async () => {
    srv = await startDispatchServer({
      port: 0,
      publicHost: "127.0.0.1",
      humanDispatchNumber: "+18005550199",
      tokenDelayMs: 25
    });
  });

  afterAll(async () => {
    await srv.close();
  });

  it("serves healthcheck metadata and fleet count", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string; fleetUnits: number };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("dispatchpulse-twilio");
    expect(body.fleetUnits).toBeGreaterThanOrEqual(4);
  });

  it("returns valid ConversationRelay TwiML XML from POST /twiml", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/twiml?unitId=UNIT-402`, {
      method: "POST"
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    expect(xml).toContain("<ConversationRelay");
    expect(xml).toContain("ws://127.0.0.1/ws/conversation-relay");
    expect(xml).toContain("UNIT-402");
  });

  it("handles CORS preflight OPTIONS requests", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/health`, { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("returns structured local-sandbox response on POST /api/outbound-call without env secrets", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/outbound-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "+14155550142", unitId: "UNIT-118" })
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; mode: string; unitId: string };
    expect(data.ok).toBe(true);
    expect(data.mode).toBe("local-sandbox");
    expect(data.unitId).toBe("UNIT-118");
  });

  it("rejects malformed JSON on POST /api/outbound-call with 400", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/outbound-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json"
    });
    expect(res.status).toBe(400);
  });

  it("handles JSON HandoffData payload cleanly on POST /handoff", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CallSid: "CA-JSON-1",
        HandoffData: JSON.stringify({
          reason: "caller_requested_human",
          severity: "warning",
          unitId: "UNIT-205",
          cargo: "Insulin",
          milepost: "I-10 MP 312",
          currentTempC: 10.2,
          targetRangeC: "2C to 8C",
          stabilityRemainingMin: 20,
          dispatchOrderId: null,
          assignedDepot: null,
          summary: "Manual JSON check"
        })
      })
    });
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain("UNIT-205");
  });

  it("rejects unknown WebSocket upgrade paths cleanly", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/unknown-route`);
    const closed = await new Promise<boolean>((resolve) => {
      ws.on("error", () => resolve(true));
      ws.on("close", () => resolve(true));
    });
    expect(closed).toBe(true);
  });

  it("executes full duplex setup -> prompt -> barge-in interrupt -> reroute -> dtmf -> end/handoff over live WebSockets", async () => {
    const opsWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ops-feed`);
    const relayWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);

    await Promise.all([
      new Promise<void>((res) => opsWs.once("open", () => res())),
      new Promise<void>((res) => relayWs.once("open", () => res()))
    ]);

    const opsMessages: Array<{ type: string; event?: { messageType: string } }> = [];
    opsWs.on("message", (raw) => {
      opsMessages.push(JSON.parse(raw.toString()));
    });

    const relayFrames: Array<{ type: string; token?: string; last?: boolean; handoffData?: string }> = [];
    relayWs.on("message", (raw) => {
      relayFrames.push(JSON.parse(raw.toString()));
    });

    const sendFrame = (obj: unknown) => relayWs.send(JSON.stringify(obj));

    sendFrame({
      type: "setup",
      sessionId: "VX-LIVE-1",
      accountSid: "AC123",
      callSid: "CA-LIVE-9001",
      from: "+14155550142",
      to: "+18005550100"
    });
    await new Promise((r) => setTimeout(r, 40));

    const countBefore = relayFrames.length;
    sendFrame({
      type: "prompt",
      voicePrompt: "Unit 402 compressor outage at milepost 218, temp is 14.1 C",
      last: true
    });

    await new Promise<void>((resolve) => {
      const check = () => {
        if (relayFrames.length > countBefore) {
          resolve();
        } else {
          setTimeout(check, 5);
        }
      };
      check();
    });

    sendFrame({
      type: "interrupt",
      utteranceUntilInterrupt: "UNIT-402 critical excursion"
    });
    await new Promise((r) => setTimeout(r, 70));
    const countAfterInterrupt = relayFrames.length;
    await new Promise((r) => setTimeout(r, 80));
    expect(relayFrames.length).toBe(countAfterInterrupt);

    sendFrame({
      type: "prompt",
      voicePrompt: "Correction, I passed exit 258 and I am at milepost 268",
      last: true
    });
    await new Promise<void>((resolve) => {
      const waitEnd = () => {
        const last = relayFrames.at(-1);
        if (last?.type === "text" && last.last === true) resolve();
        else setTimeout(waitEnd, 10);
      };
      waitEnd();
    });
    const combinedCorrection = relayFrames
      .slice(countAfterInterrupt)
      .map((f) => f.token || "")
      .join("");
    expect(combinedCorrection).toContain("milepost 268");
    expect(combinedCorrection).toContain("Medford");

    sendFrame({
      type: "prompt",
      voicePrompt: "Transfer me to a human supervisor",
      last: true
    });
    await new Promise<void>((resolve) => {
      const waitEndFrame = () => {
        if (relayFrames.some((f) => f.type === "end")) resolve();
        else setTimeout(waitEndFrame, 10);
      };
      waitEndFrame();
    });
    const endFrame = relayFrames.find((f) => f.type === "end");
    expect(endFrame?.handoffData).toBeTruthy();

    const form = new URLSearchParams({
      CallSid: "CA-LIVE-9001",
      HandoffData: endFrame!.handoffData!
    });
    const handoffRes = await fetch(`http://127.0.0.1:${srv.port}/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString()
    });
    expect(handoffRes.status).toBe(200);
    const handoffXml = await handoffRes.text();
    expect(handoffXml).toContain("<Dial>+18005550199</Dial>");
    expect(handoffXml).toContain("UNIT-402");

    const incRes = await fetch(`http://127.0.0.1:${srv.port}/api/incidents`);
    const incJson = (await incRes.json()) as {
      incidents: Array<{ callSid: string; interruptedTurns: number; unitId: string }>;
    };
    const rec = incJson.incidents.find((i) => i.callSid === "CA-LIVE-9001");
    expect(rec?.unitId).toBe("UNIT-402");
    expect(rec?.interruptedTurns).toBe(1);
    expect(opsMessages.some((m) => m.type === "wire")).toBe(true);

    opsWs.close();
    relayWs.close();
  });
});
