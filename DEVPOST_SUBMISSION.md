# Devpost Submission Kit — `DispatchPulse` (`Twilio Voice AI Hackathon`, `$30,000` Cash Pool)

- **Hackathon URL:** https://twilio.devpost.com/
- **Deadline:** `January 25, 2027 @ 5:00 PM PT` (`2027-01-26 08:00 UTC+7`)
- **Track:** **Track 1: The Voice AI Agent**
- **License:** MIT (`https://github.com/cocvn157/dispatchpulse-twilio/blob/main/LICENSE`)

---

## Submission Checklist & Links

- **Project Name:** `DispatchPulse`
- **Tagline / Pitch (<= 60 chars):** `Sub-second ConversationRelay dispatcher for cold-chain trucks`
- **Public Code Repository:** `https://github.com/cocvn157/dispatchpulse-twilio`
- **Live App / Hosted Trigger Link (Testing Access):** `https://cocvn157.github.io/dispatchpulse-twilio/`
- **Local Demo Video to Upload to YouTube (`< 3 min`, Public):** `C:\Users\NITRO\.gemini\antigravity\scratch\twilio-dispatchpulse\demo\dispatchpulse-demo.mp4` (`27.63s`, `1280x720`, `1.72 MiB`)
- **Direct CDN MP4 Backup (`HTTP 200`):** `https://cdn.jsdelivr.net/gh/cocvn157/dispatchpulse-twilio@0d9dd7b8b63404d9c9229346e889a36a5077c276/dispatchpulse-demo.mp4`

---

## Copy-Paste Text Description (`What to Submit`)

### What it does & who it is for
**DispatchPulse** is a real-time emergency voice AI dispatcher built for cold-chain trucking fleets carrying high-value temperature-sensitive pharmaceuticals (`$265K–$540K` biologics, mRNA vials, cryo plasma). When a trailer reefer alarm trips on the interstate, drivers cannot safely tap mobile forms—they call a hotline that immediately triages trailer thermal excursion margins (`excursionDeltaC`, stability decay time remaining), dispatches the nearest mobile rescue depot along their highway corridor, handles noisy-highway keypad DTMF overrides (`402#`), accepts mid-sentence barge-in location corrections, and executes warm supervisor transfers with structured telemetry attached.

### How it uses Twilio ConversationRelay
1. **TwiML Voice Webhook (`POST /twiml`):** Returns `<Response><Connect action=".../handoff"><ConversationRelay url="wss://.../ws/conversation-relay" ttsProvider="Google" transcriptionProvider="Deepgram" interruptible="true" dtmfDetection="true" /></Connect></Response>`.
2. **Real-Time WebSocket Engine (`/ws/conversation-relay`):** Handles bidirectional JSON protocol frames (`setup`, `prompt`, `interrupt`, `dtmf`, `error` incoming; streamed `text` token chunks and `end` outgoing).
3. **True `AbortController` Barge-In:** As soon as Twilio emits `{"type":"interrupt","utteranceUntilInterrupt":"..."}`, the server aborts the active streaming loop immediately so stale dispatch speech stops cleanly, then preserves interrupted context so caller corrections (e.g., *"Correction, I passed exit 258, I am at milepost 268"*) dynamically reroute the assigned rescue depot without repeating previous instructions.
4. **Structured Handoff (`POST /handoff`):** On supervisor escalation, emits `{"type":"end","handoffData":"..."}` scrubbed of any sensitive PCI patterns and replies with `<Say>` + `<Dial>` TwiML to bridge a live human coordinator.
5. **BYO LLM + Zero-Key Fallback:** Supports Gemini, OpenAI, and Anthropic via environment config, backed by a deterministic cold-chain reasoning engine so tests and live demos run reliably end-to-end.

### Testing Access Instructions for Judges
- **Zero-setup live web console:** Open `https://cocvn157.github.io/dispatchpulse-twilio/`, click **Start live call**, trigger scenarios `1` through `4`, type custom caller prompts, press the interactive DTMF keypad, and click **Interrupt** mid-speech to inspect live ConversationRelay JSON frames and PCI-scrubbed `handoffData`.
- **Optional live PSTN webhook setup:** Clone `https://github.com/cocvn157/dispatchpulse-twilio`, run `npm install && npm start` (or click deploy via `render.yaml`), point a Twilio Free Trial number's Voice webhook to `POST https://<host>/twiml`, and dial the number directly.
