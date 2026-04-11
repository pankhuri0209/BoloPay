# BoloPay ₿

> Voice-first Bitcoin Lightning payments. UPI, but on Lightning Network.

Speak a payment command in English or Hindi. BoloPay transcribes it, converts currency, confirms with you, and sends sats over Lightning — all hands-free.

---

## Demo flows

**English**
```
You:  "Send Priya 100 sats"
App:  "Send 100 satoshis to Priya. Say yes to confirm."
You:  "Yes"
App:  "Sent 100 satoshis to Priya. Done!"
```

**Hindi**
```
You:  "Priya ko 500 satoshi bhejo"
App:  "Priya ko 500 satoshi bhejein? Haan bolein."
You:  "Haan"
App:  "Priya ko 500 satoshi bhej diye. Ho gaya!"
```

**Currency conversion**
```
You:  "Send mom 10 dollars"
App:  Fetches live BTC price → "Send 14,285 satoshis to Mom (10 USD). Say yes to confirm."
```

---

## Quick start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env`:

| Variable | Description |
|---|---|
| `OPENAI_API_KEY` | OpenAI key for Whisper STT + GPT-4o fallback |
| `LNBITS_URL` | LNbits instance URL (default: `https://legend.lnbits.com`) |
| `LNBITS_ADMIN_KEY` | Admin key from your LNbits wallet settings |
| `LNBITS_INVOICE_KEY` | Invoice key from your LNbits wallet settings |
| `SPENDING_LIMIT_SATS` | Payments above this require PIN (default: 10000) |
| `MOCK_PAYMENTS` | Set `true` to simulate payments without real sats |
| `PORT` | Server port (default: 3000) |

### 3. Start the server

```bash
npm start
# or for auto-reload during development:
npm run dev
```

### 4. Open the app

```
http://localhost:3000
```

---

## Running without LNbits keys (demo mode)

Set `MOCK_PAYMENTS=true` in `.env`. The full voice flow works — transcription, intent parsing, FX conversion, confirmation — but the payment is simulated with a 2-second delay and a fake success response.

You still need an `OPENAI_API_KEY` for Whisper STT. If you don't have one, click the tip chips on the home screen to run demo commands without a microphone.

---

## Getting LNbits keys

1. Go to [legend.lnbits.com](https://legend.lnbits.com)
2. Create a new wallet (no account needed)
3. Click the wallet → **API info** tab
4. Copy **Admin key** and **Invoice/read key**
5. Fund the wallet from the top-up section or a Lightning faucet

For testnet: use a MutinyNet-connected LNbits instance and the [MutinyNet faucet](https://faucet.mutinynet.com).

---

## Project structure

```
bolopay/
├── frontend/
│   ├── index.html       UI shell
│   ├── app.js           State machine, recording, API calls, TTS
│   └── styles.css       Dark Bitcoin-orange theme
├── backend/
│   ├── server.js        Express routes
│   ├── whisper.js       OpenAI Whisper STT
│   ├── intentParser.js  Regex + GPT-4o intent extraction
│   ├── fxConverter.js   CoinGecko currency → sats
│   ├── lnbits.js        LNbits REST API wrapper
│   ├── contacts.js      JSON contact store + fuzzy matching
│   └── tts.js           Multilingual TTS templates
├── .env.example
├── package.json
└── README.md
```

---

## API reference

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/transcribe` | Audio → text (Whisper) |
| `POST` | `/api/parse-intent` | Text → `{ recipient, sats, lightningAddress }` |
| `POST` | `/api/confirm` | Detect yes/no from transcribed response |
| `POST` | `/api/pay` | Execute Lightning payment |
| `POST` | `/api/contacts` | Save a contact |
| `GET` | `/api/contacts` | List all contacts |
| `GET` | `/api/balance` | Wallet balance in sats |
| `GET` | `/api/health` | Server status |

---

## Supported languages

Voice input is auto-detected by Whisper (90+ languages). TTS responses are provided in:

| Language | Code | Confirmation words |
|---|---|---|
| English | `en-US` | yes, confirm, send, ok |
| Hindi | `hi-IN` | haan, ha, theek hai, bhejo |
| Spanish | `es-ES` | si, confirmar |
| French | `fr-FR` | oui, confirmer |

---

## Supported currencies

Converted to sats in real time via CoinGecko:

`SATS` · `BTC` · `USD` · `INR` · `EUR` · `GBP` · `JPY`

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla HTML/CSS/JS |
| Backend | Node.js + Express |
| STT | OpenAI Whisper (whisper-1) |
| Intent parsing | Regex + GPT-4o fallback |
| TTS | Web Speech API (SpeechSynthesis) |
| Lightning | LNbits REST API |
| FX rates | CoinGecko API (free, no key) |
| Contacts | JSON flat file + Levenshtein fuzzy match |

---

Built for the MIT Bitcoin Hackathon.
