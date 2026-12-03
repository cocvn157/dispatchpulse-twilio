import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Hash,
  Mic,
  MicOff,
  PhoneCall,
  PhoneForwarded,
  PhoneOff,
  Radio,
  Send,
  Volume2,
  VolumeX
} from "lucide-react";
import { DispatchSession } from "../shared/dispatchEngine";
import { FLEET_UNITS } from "../shared/fleetData";
import type {
  IncidentReceipt,
  IncomingRelayMessage,
  TranscriptEntry,
  WireFrameEvent
} from "../shared/protocol";
import { WaveformCanvas } from "./components/WaveformCanvas";

const TWIML_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="https://dispatchpulse.example.com/handoff">
    <ConversationRelay
      url="wss://dispatchpulse.example.com/ws/conversation-relay"
      welcomeGreeting="DispatchPulse cold-chain emergency desk. State your truck unit number or dial 3 digits followed by pound."
      ttsProvider="Google"
      transcriptionProvider="Deepgram"
      language="en-US"
      interruptible="true"
      dtmfDetection="true" />
  </Connect>
</Response>`;

const DTMF_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

export function App() {
  const sessionRef = useRef<DispatchSession>(new DispatchSession({ provider: "deterministic" }));
  const streamTimerRef = useRef<number | null>(null);
  const feedBottomRef = useRef<HTMLDivElement | null>(null);

  const [callActive, setCallActive] = useState(false);
  const [speakingText, setSpeakingText] = useState("");
  const [voiceMode, setVoiceMode] = useState<"idle" | "caller" | "agent" | "interrupted">("idle");
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [wireEvents, setWireEvents] = useState<WireFrameEvent[]>([]);
  const [receipt, setReceipt] = useState<IncidentReceipt>(() => sessionRef.current.getReceipt());
  const [promptInput, setPromptInput] = useState("");
  const [dtmfDialed, setDtmfDialed] = useState("");
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [micListening, setMicListening] = useState(false);
  const [rightTab, setRightTab] = useState<"wire" | "twiml">("wire");

  const speechSupported = useMemo(
    () =>
      typeof window !== "undefined" &&
      Boolean(
        (window as unknown as Record<string, unknown>).SpeechRecognition ||
          (window as unknown as Record<string, unknown>).webkitSpeechRecognition
      ),
    []
  );

  useEffect(() => {
    feedBottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [transcripts.length]);

  useEffect(() => {
    return () => {
      if (streamTimerRef.current !== null) {
        window.clearInterval(streamTimerRef.current);
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const syncFromSession = () => {
    const s = sessionRef.current;
    setTranscripts([...s.transcripts]);
    setWireEvents([...s.wireEvents]);
    setReceipt(s.getReceipt());
  };

  const stopAgentStream = () => {
    if (streamTimerRef.current !== null) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  };

  const streamAgentTokens = (tokens: string[], fullText: string) => {
    stopAgentStream();
    if (tokens.length === 0) {
      setVoiceMode("idle");
      setSpeakingText("");
      return;
    }

    if (ttsEnabled && typeof window !== "undefined" && "speechSynthesis" in window) {
      const utter = new SpeechSynthesisUtterance(fullText);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    }

    setVoiceMode("agent");
    let idx = 0;
    let built = "";
    streamTimerRef.current = window.setInterval(() => {
      if (idx >= tokens.length) {
        stopAgentStream();
        setSpeakingText("");
        setVoiceMode("idle");
        return;
      }
      built += tokens[idx];
      idx += 1;
      setSpeakingText(built);
    }, 110);
  };

  const sendToEngine = async (msg: IncomingRelayMessage) => {
    const out = await sessionRef.current.handleMessage(msg);
    syncFromSession();
    if (out.tokens.length > 0) {
      streamAgentTokens(out.tokens, out.spokenText);
    }
    if (out.endCall) {
      window.setTimeout(() => setCallActive(false), 1200);
    }
  };

  const startCall = async () => {
    stopAgentStream();
    sessionRef.current = new DispatchSession({ provider: "deterministic" });
    setDtmfDialed("");
    setSpeakingText("");
    setCallActive(true);
    setVoiceMode("idle");

    await sendToEngine({
      type: "setup",
      sessionId: `VX-${Date.now().toString().slice(-6)}`,
      accountSid: "AC_DEMO_CONVERSATION_RELAY",
      callSid: `CA-${Math.random().toString(16).slice(2, 10).toUpperCase()}`,
      from: "+14155550142",
      to: "+18005550100",
      customParameters: { corridor: "I-5 North" }
    });
  };

  const resetCall = () => {
    stopAgentStream();
    sessionRef.current = new DispatchSession({ provider: "deterministic" });
    setCallActive(false);
    setSpeakingText("");
    setDtmfDialed("");
    setVoiceMode("idle");
    syncFromSession();
  };

  const handleInterruptNow = async () => {
    const partial = speakingText || "active dispatch instructions";
    stopAgentStream();
    setSpeakingText("");
    setVoiceMode("interrupted");
    if (!callActive) {
      await startCall();
    }
    await sendToEngine({
      type: "interrupt",
      utteranceUntilInterrupt: partial
    });
  };

  const runScenario = async (kind: "spike" | "barge" | "dtmf" | "handoff") => {
    if (!callActive) {
      await startCall();
    }
    if (kind === "spike") {
      setVoiceMode("caller");
      await sendToEngine({
        type: "prompt",
        voicePrompt: "This is Unit 402 near milepost 218. Reefer compressor failed and temp hit 13.8 degrees Celsius.",
        lang: "en-US",
        last: true
      });
    } else if (kind === "barge") {
      const partial = speakingText || "Dispatched Ray Alvarez from Redding Hub to I-5 North milepost 218";
      stopAgentStream();
      setSpeakingText("");
      setVoiceMode("interrupted");
      await sendToEngine({
        type: "interrupt",
        utteranceUntilInterrupt: partial
      });
      await sendToEngine({
        type: "prompt",
        voicePrompt: "Wait, correction — I actually passed exit 258, I am at milepost 262 right now.",
        lang: "en-US",
        last: true
      });
    } else if (kind === "dtmf") {
      for (const d of ["4", "0", "2", "#"]) {
        setDtmfDialed((prev) => `${prev}${d}`.slice(-8));
        await sendToEngine({ type: "dtmf", digit: d });
      }
    } else if (kind === "handoff") {
      await sendToEngine({
        type: "prompt",
        voicePrompt: "Cargo stability is critical. Transfer me to a human cold-chain supervisor now.",
        lang: "en-US",
        last: true
      });
    }
  };

  const handleSendPrompt = async () => {
    const clean = promptInput.trim();
    if (!clean) return;
    setPromptInput("");
    if (!callActive) {
      await startCall();
    }
    if (speakingText) {
      stopAgentStream();
      await sendToEngine({
        type: "interrupt",
        utteranceUntilInterrupt: speakingText
      });
      setSpeakingText("");
    }
    setVoiceMode("caller");
    await sendToEngine({
      type: "prompt",
      voicePrompt: clean,
      lang: "en-US",
      last: true
    });
  };

  const handleDtmfPress = async (digit: string) => {
    if (!callActive) {
      await startCall();
    }
    setDtmfDialed((prev) => `${prev}${digit}`.slice(-10));
    await sendToEngine({ type: "dtmf", digit });
  };

  const handleMicCapture = () => {
    if (!speechSupported || micListening) return;
    const w = window as unknown as Record<string, unknown>;
    const Ctor = (w.SpeechRecognition || w.webkitSpeechRecognition) as new () => {
      lang: string;
      interimResults: boolean;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = false;
    setMicListening(true);
    setVoiceMode("caller");
    rec.onresult = (ev) => {
      const text = ev.results[0]?.[0]?.transcript || "";
      if (text) {
        setPromptInput(text);
      }
    };
    rec.onerror = () => setMicListening(false);
    rec.onend = () => setMicListening(false);
    rec.start();
  };

  const sevDot =
    receipt.severity === "critical" ? "crit" : receipt.severity === "warning" ? "warn" : "ok";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark">
            <Radio size={18} strokeWidth={1.5} />
          </div>
          <div>
            <h1 className="brand-title">DispatchPulse</h1>
            <p className="brand-subtitle">
              Twilio ConversationRelay cold-chain emergency dispatcher
            </p>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="status-pill">
            <span className={`status-dot ${callActive ? sevDot : ""}`} />
            <span>{callActive ? `Call ${receipt.callSid}` : "Standby ready"}</span>
          </div>

          <button
            type="button"
            className={`btn ${ttsEnabled ? "btn-active" : ""}`}
            onClick={() => setTtsEnabled((v) => !v)}
          >
            {ttsEnabled ? <Volume2 size={15} strokeWidth={1.5} /> : <VolumeX size={15} strokeWidth={1.5} />}
            <span>{ttsEnabled ? "Voice audio on" : "Voice audio off"}</span>
          </button>

          {!callActive ? (
            <button type="button" className="btn btn-primary" onClick={startCall}>
              <PhoneCall size={15} strokeWidth={1.5} />
              <span>Start live call</span>
            </button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={resetCall}>
              <PhoneOff size={15} strokeWidth={1.5} />
              <span>End call</span>
            </button>
          )}
        </div>
      </header>

      <main className="workspace-grid">
        <section className="panel" aria-label="Voice call and barge-in console">
          <div className="panel-header">
            <h2 className="panel-title">
              <Activity size={16} strokeWidth={1.5} />
              <span>Voice Call &amp; Barge-In Console</span>
            </h2>
            <span className="panel-meta">
              Interrupts: {receipt.interruptedTurns} | DTMF: {dtmfDialed || "--"}
            </span>
          </div>

          <WaveformCanvas
            mode={voiceMode}
            label={
              voiceMode === "agent"
                ? "Agent streaming TTS tokens"
                : voiceMode === "interrupted"
                ? "Barge-in interrupt fired"
                : voiceMode === "caller"
                ? "Caller STT prompt received"
                : callActive
                ? "Connected, awaiting speech or DTMF"
                : "Idle"
            }
          />

          <div className="scenario-strip">
            <button type="button" className="scenario-btn" onClick={() => runScenario("spike")}>
              <span>1. Thermal excursion Unit 402 (13.8 C)</span>
              <span className="scenario-step">Prompt</span>
            </button>
            <button type="button" className="scenario-btn" onClick={() => runScenario("barge")}>
              <span>2. Barge-in milepost correction (MP 262)</span>
              <span className="scenario-step">Interrupt</span>
            </button>
            <button type="button" className="scenario-btn" onClick={() => runScenario("dtmf")}>
              <span>3. Noisy highway DTMF lookup (402#)</span>
              <span className="scenario-step">DTMF</span>
            </button>
            <button type="button" className="scenario-btn" onClick={() => runScenario("handoff")}>
              <span>4. Warm supervisor escalation transfer</span>
              <span className="scenario-step">End + Dial</span>
            </button>
          </div>

          <div className="transcript-feed" role="log" aria-label="Live call transcript">
            {transcripts.length === 0 ? (
              <div className="transcript-row">
                <div className="transcript-head">
                  <span>Ready</span>
                  <span>No active session</span>
                </div>
                <div className="transcript-text">
                  Click Start live call or trigger any dispatch scenario above to stream Twilio
                  ConversationRelay frames and test live barge-in interruption.
                </div>
              </div>
            ) : (
              transcripts.map((entry) => (
                <div
                  key={entry.id}
                  className={`transcript-row ${entry.role} ${entry.interrupted ? "interrupted" : ""}`}
                >
                  <div className="transcript-head">
                    <span>
                      {entry.role === "caller"
                        ? "Driver (STT)"
                        : entry.role === "agent"
                        ? "DispatchPulse (TTS)"
                        : "Relay control"}
                    </span>
                    <span>{entry.ts.slice(11, 19)}</span>
                  </div>
                  <div className="transcript-text">{entry.text}</div>
                </div>
              ))
            )}
            {speakingText ? (
              <div className="transcript-row agent">
                <div className="transcript-head">
                  <span>Streaming token buffer</span>
                  <span>interruptible</span>
                </div>
                <div className="transcript-text">{speakingText}</div>
              </div>
            ) : null}
            <div ref={feedBottomRef} />
          </div>

          <div className="composer-row">
            <input
              type="text"
              className="input-field"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void handleSendPrompt();
                }
              }}
              placeholder="Speak or type driver turn (e.g. Unit 118 temp minus 12 at milepost 145)..."
              aria-label="Caller voice prompt input"
            />
            {speechSupported ? (
              <button type="button" className="btn" onClick={handleMicCapture}>
                {micListening ? <MicOff size={15} strokeWidth={1.5} /> : <Mic size={15} strokeWidth={1.5} />}
                <span>{micListening ? "Listening" : "Mic"}</span>
              </button>
            ) : null}
            <button type="button" className="btn btn-danger" onClick={handleInterruptNow}>
              <span>Interrupt</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void handleSendPrompt()}>
              <Send size={15} strokeWidth={1.5} />
              <span>Send turn</span>
            </button>
          </div>

          <div className="keypad-and-telemetry">
            <div>
              <div className="panel-meta" style={{ marginBottom: 8 }}>
                <Hash size={12} strokeWidth={1.5} style={{ verticalAlign: "middle", marginRight: 4 }} />
                DTMF Keypad ({FLEET_UNITS.map((u) => u.dtmfCode).join(" / ")})
              </div>
              <div className="dtmf-pad">
                {DTMF_KEYS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="dtmf-key"
                    onClick={() => void handleDtmfPress(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>

            <div className="telemetry-card">
              <div className="kpi-grid">
                <div className="kpi-cell">
                  <div className="kpi-label">Active unit</div>
                  <div className="kpi-val">{receipt.unitId || "Unassigned"}</div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Trailer temp</div>
                  <div
                    className={`kpi-val ${
                      receipt.severity === "critical"
                        ? "crit"
                        : receipt.severity === "warning"
                        ? "warn"
                        : "ok"
                    }`}
                  >
                    {receipt.currentTempC !== null ? `${receipt.currentTempC} C` : "--"}
                  </div>
                </div>
                <div className="kpi-cell">
                  <div className="kpi-label">Stability window</div>
                  <div className="kpi-val">
                    {receipt.stabilityRemainingMin !== null
                      ? `${receipt.stabilityRemainingMin} min`
                      : "--"}
                  </div>
                </div>
              </div>

              <div className="receipt-box">
                <div className="receipt-row">
                  <span className="receipt-k">Cargo</span>
                  <span className="receipt-v">{receipt.cargo || "Awaiting lookup"}</span>
                </div>
                <div className="receipt-row">
                  <span className="receipt-k">Protocol action</span>
                  <span className="receipt-v">{receipt.recommendedAction}</span>
                </div>
                {receipt.dispatchOrder ? (
                  <div className="receipt-row">
                    <span className="receipt-k">Rescue unit dispatched</span>
                    <span className="receipt-v">
                      {receipt.dispatchOrder.depotName} ({receipt.dispatchOrder.mechanicLead}, ETA{" "}
                      {receipt.dispatchOrder.etaMinutes} min to {receipt.dispatchOrder.milepost})
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </section>

        <section className="panel" aria-label="Twilio ConversationRelay wire monitor">
          <div className="panel-header">
            <h2 className="panel-title">
              <PhoneForwarded size={16} strokeWidth={1.5} />
              <span>ConversationRelay Wire &amp; Handoff</span>
            </h2>

            <div className="tab-row">
              <button
                type="button"
                className={`tab-btn ${rightTab === "wire" ? "active" : ""}`}
                onClick={() => setRightTab("wire")}
              >
                Wire frames ({wireEvents.length})
              </button>
              <button
                type="button"
                className={`tab-btn ${rightTab === "twiml" ? "active" : ""}`}
                onClick={() => setRightTab("twiml")}
              >
                TwiML connector
              </button>
            </div>
          </div>

          {rightTab === "wire" ? (
            <div className="wire-log">
              {wireEvents.length === 0 ? (
                <div className="wire-item">
                  <div className="wire-head">
                    <span>No frames captured yet</span>
                    <span>ws /ws/conversation-relay</span>
                  </div>
                  <pre className="wire-json">
                    Waiting for setup frame from Twilio ConversationRelay.
                  </pre>
                </div>
              ) : (
                [...wireEvents].reverse().map((evt) => (
                  <div key={evt.id} className="wire-item">
                    <div className="wire-head">
                      <span>
                        <span className="wire-tag">{evt.messageType}</span> ({evt.direction})
                      </span>
                      <span>
                        {evt.latencyMs !== undefined ? `${evt.latencyMs} ms` : evt.ts.slice(11, 19)}
                      </span>
                    </div>
                    <pre className="wire-json">{JSON.stringify(evt.payload, null, 2)}</pre>
                  </div>
                ))
              )}
            </div>
          ) : (
            <pre className="twiml-pre">{TWIML_SAMPLE}</pre>
          )}

          <div className="telemetry-card">
            <div className="panel-header">
              <span className="panel-title" style={{ fontSize: 13 }}>
                Supervisor handoffData payload (PCI-scrubbed)
              </span>
              <span className="panel-meta">POST /handoff</span>
            </div>
            {receipt.handoff ? (
              <pre className="wire-json">{JSON.stringify(receipt.handoff, null, 2)}</pre>
            ) : (
              <div className="panel-meta">
                No warm transfer initiated yet. Ask for a supervisor or click scenario 4 to emit an
                end frame with structured handoffData.
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
export default App;
