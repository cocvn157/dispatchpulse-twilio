import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { DispatchSession, LlmConfig } from "../shared/dispatchEngine.js";
import { FLEET_UNITS } from "../shared/fleetData.js";
import type {
  HandoffPayload,
  IncidentReceipt,
  IncomingRelayMessage,
  OutgoingEndMessage,
  OutgoingTextMessage,
  WireFrameEvent
} from "../shared/protocol.js";
import { buildConversationRelayTwiml, buildHandoffTwiml } from "./twiml.js";

export interface DispatchServerConfig {
  port?: number;
  publicHost?: string;
  humanDispatchNumber?: string;
  llm?: LlmConfig;
  tokenDelayMs?: number;
  staticDir?: string;
}

export interface DispatchServerHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
  getIncidents: () => IncidentReceipt[];
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

async function readRequestBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(body));
}

export async function startDispatchServer(
  config: DispatchServerConfig = {}
): Promise<DispatchServerHandle> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = config.staticDir ?? path.resolve(__dirname, "../dist");
  const humanNumber = config.humanDispatchNumber ?? process.env.HUMAN_DISPATCH_NUMBER ?? "+18005550199";
  const tokenDelayMs = config.tokenDelayMs ?? 18;
  const incidents = new Map<string, IncidentReceipt>();
  const opsClients = new Set<WebSocket>();

  const llmConfig: LlmConfig = config.llm ?? {
    provider: (process.env.LLM_PROVIDER as LlmConfig["provider"]) || "deterministic",
    apiKey:
      process.env.GEMINI_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY,
    model: process.env.LLM_MODEL
  };

  function broadcastOps(payload: {
    type: "wire" | "receipt";
    event?: WireFrameEvent;
    receipt?: IncidentReceipt;
  }): void {
    const raw = JSON.stringify(payload);
    for (const client of opsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        service: "dispatchpulse-twilio",
        activeIncidents: incidents.size,
        fleetUnits: FLEET_UNITS.length,
        llmProvider: llmConfig.provider
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/incidents") {
      sendJson(res, 200, {
        incidents: Array.from(incidents.values())
      });
      return;
    }

    if ((req.method === "POST" || req.method === "GET") && pathname === "/twiml") {
      const host = config.publicHost || req.headers.host || "localhost:8787";
      const wsProto = host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "ws" : "wss";
      const httpProto = wsProto === "wss" ? "https" : "http";
      const unitId = reqUrl.searchParams.get("unitId") || undefined;
      const xml = buildConversationRelayTwiml({
        wsUrl: `${wsProto}://${host}/ws/conversation-relay`,
        handoffActionUrl: `${httpProto}://${host}/handoff`,
        unitId
      });
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    if (req.method === "POST" && pathname === "/handoff") {
      const rawBody = await readRequestBody(req);
      let handoff: HandoffPayload | null = null;
      let callSid = "";
      if (rawBody.trim().startsWith("{")) {
        const parsed = JSON.parse(rawBody) as { HandoffData?: string; CallSid?: string };
        callSid = parsed.CallSid || "";
        if (parsed.HandoffData) {
          handoff = JSON.parse(parsed.HandoffData) as HandoffPayload;
        }
      } else {
        const params = new URLSearchParams(rawBody);
        callSid = params.get("CallSid") || "";
        const hd = params.get("HandoffData");
        if (hd) {
          try {
            handoff = JSON.parse(hd) as HandoffPayload;
          } catch {
            handoff = null;
          }
        }
      }

      if (callSid && incidents.has(callSid) && handoff) {
        const prev = incidents.get(callSid)!;
        const updated: IncidentReceipt = { ...prev, handoff, updatedAt: new Date().toISOString() };
        incidents.set(callSid, updated);
        broadcastOps({ type: "receipt", receipt: updated });
      }

      const xml = buildHandoffTwiml(handoff, humanNumber);
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    if (req.method === "POST" && pathname === "/api/outbound-call") {
      const bodyStr = await readRequestBody(req);
      let toNumber = "";
      let unitId = "UNIT-402";
      try {
        const parsed = JSON.parse(bodyStr || "{}") as { to?: string; unitId?: string };
        toNumber = parsed.to || "";
        unitId = parsed.unitId || "UNIT-402";
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid JSON payload" });
        return;
      }

      const sid = process.env.TWILIO_ACCOUNT_SID;
      const token = process.env.TWILIO_AUTH_TOKEN;
      const from = process.env.TWILIO_PHONE_NUMBER;
      const host = config.publicHost || req.headers.host || "localhost:8787";
      const twimlUrl = `https://${host}/twiml?unitId=${encodeURIComponent(unitId)}`;

      if (sid && token && from && toNumber) {
        const auth = Buffer.from(`${sid}:${token}`).toString("base64");
        const form = new URLSearchParams({ To: toNumber, From: from, Url: twimlUrl });
        const twRes = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`,
          {
            method: "POST",
            headers: {
              Authorization: `Basic ${auth}`,
              "Content-Type": "application/x-www-form-urlencoded"
            },
            body: form.toString()
          }
        );
        const twJson = await twRes.json();
        sendJson(res, twRes.status, { ok: twRes.ok, mode: "twilio-live", result: twJson });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        mode: "local-sandbox",
        message: "TWILIO_ACCOUNT_SID not configured; generated verified ConversationRelay TwiML target.",
        twimlUrl,
        unitId
      });
      return;
    }

    // Serve built web app when staticDir exists
    if (req.method === "GET" && existsSync(staticDir)) {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.join(staticDir, rel);
      if (filePath.startsWith(staticDir) && existsSync(filePath) && statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
        res.end(readFileSync(filePath));
        return;
      }
      const indexFile = path.join(staticDir, "index.html");
      if (existsSync(indexFile)) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(readFileSync(indexFile));
        return;
      }
    }

    sendJson(res, 404, { error: "Not found" });
  });

  const wssRelay = new WebSocketServer({ noServer: true });
  const wssOps = new WebSocketServer({ noServer: true });

  wssOps.on("connection", (ws) => {
    opsClients.add(ws);
    ws.on("close", () => opsClients.delete(ws));
  });

  wssRelay.on("connection", (ws) => {
    const session = new DispatchSession(llmConfig);
    let activeAbort: AbortController | null = null;

    ws.on("message", async (raw) => {
      let msg: IncomingRelayMessage;
      try {
        msg = JSON.parse(raw.toString()) as IncomingRelayMessage;
      } catch {
        return;
      }

      // Immediately halt any in-flight token streaming on barge-in interrupt
      if (msg.type === "interrupt" && activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }

      const out = await session.handleMessage(msg);
      incidents.set(out.receipt.callSid, out.receipt);
      for (const evt of out.events) {
        broadcastOps({ type: "wire", event: evt });
      }
      broadcastOps({ type: "receipt", receipt: out.receipt });

      if (out.tokens.length > 0 && ws.readyState === WebSocket.OPEN) {
        const controller = new AbortController();
        activeAbort = controller;

        for (let i = 0; i < out.tokens.length; i++) {
          if (controller.signal.aborted || ws.readyState !== WebSocket.OPEN) {
            break;
          }
          const isLast = i === out.tokens.length - 1;
          const frame: OutgoingTextMessage = {
            type: "text",
            token: out.tokens[i],
            last: isLast
          };
          ws.send(JSON.stringify(frame));

          if (!isLast && tokenDelayMs > 0) {
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, tokenDelayMs);
              controller.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(t);
                  resolve();
                },
                { once: true }
              );
            });
          }
        }

        if (activeAbort === controller) {
          activeAbort = null;
        }
      }

      if (out.endCall && out.handoff && ws.readyState === WebSocket.OPEN) {
        const endFrame: OutgoingEndMessage = {
          type: "end",
          handoffData: JSON.stringify(out.handoff)
        };
        ws.send(JSON.stringify(endFrame));
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (pathname === "/ws/conversation-relay") {
      wssRelay.handleUpgrade(req, socket, head, (ws) => wssRelay.emit("connection", ws, req));
      return;
    }
    if (pathname === "/ws/ops-feed") {
      wssOps.handleUpgrade(req, socket, head, (ws) => wssOps.emit("connection", ws, req));
      return;
    }
    socket.destroy();
  });

  const listenPort = config.port ?? Number(process.env.PORT ?? 8787);
  await new Promise<void>((resolve) => {
    server.listen(listenPort, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;

  return {
    server,
    port: actualPort,
    getIncidents: () => Array.from(incidents.values()),
    close: async () => {
      for (const c of opsClients) c.close();
      wssRelay.close();
      wssOps.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  startDispatchServer().then((handle) => {
    console.log(`DispatchPulse Twilio ConversationRelay server listening on http://127.0.0.1:${handle.port}`);
  });
}
