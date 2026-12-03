# DispatchPulse — Twilio ConversationRelay Cold-Chain Emergency Dispatcher

Real-time bidirectional voice AI dispatcher for refrigerated biologics and cold-chain highway emergencies, built on **Twilio ConversationRelay** (`<Connect><ConversationRelay>`), **WebSockets**, and **Node.js / TypeScript / React 19**.

- **Track:** Track 1 — The Voice AI Agent (`Twilio Voice AI Hackathon`)
- **Live Interactive Demo & Simulator:** https://cocvn157.github.io/dispatchpulse-twilio/
- **Repository:** https://github.com/cocvn157/dispatchpulse-twilio
- **License:** MIT (`LICENSE` at repository root)

---

## Architecture

```mermaid
flowchart LR
  Driver["Driver Phone Call / Browser Mic"] -->|PSTN Voice or DTMF| Twilio["Twilio ConversationRelay (Deepgram STT + Google TTS)"]
  Twilio <-->|"WSS JSON frames: setup, prompt, text, interrupt, dtmf, end"| Relay["DispatchPulse WS Server (/ws/conversation-relay)"]
  Relay --> Engine["DispatchSession Engine + BYO-LLM (Gemini / OpenAI / Anthropic / Deterministic)"]
  Engine -->|"lookup_fleet_unit / assess_excursion / dispatch_nearest_unit"| Fleet["Cold-Chain Telemetry & Rescue Depots"]
  Relay -->|"end + PCI-scrubbed handoffData JSON"| Handoff["POST /handoff -> TwiML <Dial> Supervisor"]
  Relay -->|"Live wire frames & incident receipts"| Console["Operator Console (/ws/ops-feed + GitHub Pages)"]
```

---

## Key Twilio Capabilities Implemented

1. **`POST /twiml` (`server/twiml.ts`):** Emits valid `<Response><Connect action=".../handoff"><ConversationRelay ... interruptible="true" dtmfDetection="true" ttsProvider="Google" transcriptionProvider="Deepgram" /></Connect></Response>` XML.
2. **Low-Latency Token Streaming & Instant Barge-In (`server/index.ts`):**
   - Streams agent TTS replies as word-windowed `{"type": "text", "token": "...", "last": false/true}` frames.
   - Binds an `AbortController` per active utterance so any incoming `{"type": "interrupt", "utteranceUntilInterrupt": "..."}` cancels remaining tokens mid-sentence in milliseconds and updates conversation state for milepost/location corrections.
3. **Noisy-Highway DTMF Fallback (`shared/dispatchEngine.ts`):** Buffers incoming `{"type": "dtmf", "digit": "..."}` keypresses (e.g., `4-0-2-#` or `*` to clear) so drivers on noisy interstates can lock their truck telemetry immediately.
4. **Structured Warm Supervisor Handoff (`POST /handoff`):** Emits `{"type": "end", "handoffData": "..."}` scrubbed of any PCI/card patterns via `scrubPciFromHandoff()`, then returns `<Say>` + `<Dial>` TwiML to connect a human cold-chain supervisor with full unit context.
5. **Interactive Standalone Web Console (`web/App.tsx`):** Mirrors the exact `DispatchSession` engine with live Canvas duplex audio waveform, optional Web Speech API microphone / SpeechSynthesis audio, interactive DTMF keypad, and real-time wire frame inspector.

---

## Local Setup ($0 Cost — Works With or Without External Keys)

```bash
npm install
npm test        # Runs unit tests + live loopback WebSocket ConversationRelay server tests
npm run build   # Builds standalone operator console to dist/
npm start       # Starts HTTP + ConversationRelay WebSocket server on port 8787
```

### Connect to a Live Twilio Free Trial Number

1. Start the server locally (`npm start`) and expose port `8787` via HTTPS tunnel (`ngrok http 8787`) or deploy free via `render.yaml`.
2. In your Twilio Console -> Phone Numbers -> Voice Configuration, set **A call comes in** webhook to `POST https://<your-public-host>/twiml`.
3. Call your Twilio number and say *"Unit 402 near milepost 218, temp hit 13.8 degrees Celsius"*, interrupt mid-sentence with a corrected milepost, test DTMF `402#`, or ask for a human supervisor to exercise `/handoff`.
