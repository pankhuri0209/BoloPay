// ============================================================
// server.js — BoloPay Express backend
//
// Routes:
//   POST /api/transcribe      Audio → text (Whisper)
//   POST /api/parse-intent    Text → { recipient, sats, ... }
//   POST /api/pay             Execute Lightning payment
//   POST /api/confirm         Check yes/no voice confirmation
//   POST /api/contacts        Save a contact
//   GET  /api/contacts        List all contacts
//   GET  /api/balance         Wallet balance
//   GET  /                    Serves frontend/index.html
// ============================================================

require('dotenv').config();

const express  = require('express');
const cors     = require('cors');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');

// ── Our modules ───────────────────────────────────────────────
const { transcribeAudio, isValidAudioFile } = require('./whisper');
const { parseIntent }                        = require('./intentParser');
const { convertToSats, formatSats }          = require('./fxConverter');
const { payLightningAddress, getBalance }    = require('./lnbits');
const { saveContact, fuzzyMatch, getAllContacts } = require('./contacts');
const { buildResponse, detectConfirmation }  = require('./tts');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ─────────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve frontend files from ../frontend/
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ── Multer: audio file upload ─────────────────────────────────
// Files are stored temporarily in /tmp/bolopay-audio/
const UPLOAD_DIR = path.join(require('os').tmpdir(), 'bolopay-audio');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    // Use timestamp + original extension to avoid collisions
    const ext = path.extname(file.originalname) || '.webm';
    cb(null, `audio_${Date.now()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB max (Whisper limit)
});

// ── Cleanup helper: remove temp audio file after use ──────────
function cleanupFile(filePath) {
  fs.unlink(filePath, err => {
    if (err) console.warn(`[Server] Cleanup warning: ${err.message}`);
  });
}

// ── Routes ────────────────────────────────────────────────────

/**
 * POST /api/transcribe
 * Body: multipart/form-data with field "audio" (audio file)
 * Returns: { text, language }
 */
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  console.log('\n[POST /api/transcribe]');

  if (!req.file) {
    return res.status(400).json({ error: 'No audio file uploaded' });
  }

  const filePath = req.file.path;
  console.log(`[Server] Audio saved: ${filePath} (${req.file.size} bytes)`);

  try {
    // Reject obviously invalid audio (silence, corrupt blobs)
    if (!isValidAudioFile(filePath)) {
      cleanupFile(filePath);
      return res.status(400).json({ error: 'Audio file is too small or corrupt — did you record anything?' });
    }

    const langHint = req.body.languageHint || undefined;
    const { text, detectedLanguage } = await transcribeAudio(filePath, langHint);

    cleanupFile(filePath);

    if (!text) {
      return res.status(422).json({ error: 'No speech detected. Please speak clearly and try again.' });
    }

    res.json({ text, language: detectedLanguage });

  } catch (err) {
    cleanupFile(filePath);
    console.error('[Server] Transcription error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/parse-intent
 * Body: { text: string, language: string }
 * Returns: { recipient, amount, currency, sats, lightningAddress, tts }
 */
app.post('/api/parse-intent', async (req, res) => {
  console.log('\n[POST /api/parse-intent]', req.body);

  const { text, language = 'en' } = req.body;

  if (!text) {
    return res.status(400).json({ error: 'Missing "text" field' });
  }

  try {
    // 1. Parse recipient + amount + currency from voice command
    const intent = await parseIntent(text, language);
    console.log('[Server] Parsed intent:', intent);

    // 2. Resolve contact (fuzzy match handles mishears)
    const contact = fuzzyMatch(intent.recipient);
    const lightningAddress = contact?.lightningAddress || null;

    if (!lightningAddress) {
      // Contact not found — we'll tell the user via TTS
      const tts = buildResponse(language, 'notFound', intent.recipient);
      return res.json({
        ...intent,
        sats: null,
        lightningAddress: null,
        contactFound: false,
        tts,
      });
    }

    // 3. Convert to satoshis (fetches live FX rate)
    const fx = await convertToSats(intent.amount, intent.currency);

    // 4. Build confirmation TTS
    const tts = fx.originalCurrency === 'SATS'
      ? buildResponse(language, 'confirm', contact.name, fx.sats)
      : buildResponse(language, 'confirmFX', contact.name, fx.sats, fx.originalAmount, fx.originalCurrency);

    res.json({
      recipient: contact.name,
      amount: fx.originalAmount,
      currency: fx.originalCurrency,
      sats: fx.sats,
      rate: fx.rate,
      lightningAddress,
      contactFound: true,
      rawText: intent.rawText,
      confidence: intent.confidence,
      tts,
    });

  } catch (err) {
    console.error('[Server] Parse intent error:', err.message);
    res.status(422).json({ error: err.message });
  }
});

/**
 * POST /api/confirm
 * Body: { text: string }  ← transcribed "yes" / "no" response
 * Returns: { decision: 'yes' | 'no' | 'unclear' }
 */
app.post('/api/confirm', (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ error: 'Missing "text"' });

  const decision = detectConfirmation(text);
  res.json({ decision });
});

/**
 * POST /api/pay
 * Body: { lightningAddress, sats, adminKey? }
 * Returns: { success, paymentHash, message }
 *
 * Uses LNBITS_ADMIN_KEY from env if adminKey not provided in body
 * (safer for hackathon — key stays server-side).
 */
app.post('/api/pay', async (req, res) => {
  console.log('\n[POST /api/pay]', { ...req.body, adminKey: '***' });

  const { lightningAddress, sats, language = 'en' } = req.body;
  const adminKey = req.body.adminKey || req.headers['x-admin-key'] || process.env.LNBITS_ADMIN_KEY;

  if (!lightningAddress || !sats) {
    return res.status(400).json({ error: 'Missing lightningAddress or sats' });
  }
  if (!adminKey) {
    return res.status(400).json({ error: 'No admin key provided. Set LNBITS_ADMIN_KEY in .env' });
  }

  const satsNum = parseInt(sats, 10);

  // Spending limit check
  const limit = parseInt(process.env.SPENDING_LIMIT_SATS || '10000', 10);
  if (satsNum > limit) {
    console.warn(`[Server] Payment ${satsNum} sats exceeds limit ${limit} sats`);
    // In a full implementation, you'd request PIN here.
    // For the hackathon demo, we log a warning but allow it.
    console.warn('[Server] (Spending limit check: would require PIN in production)');
  }

  try {
    const result = await payLightningAddress(adminKey, lightningAddress, satsNum);

    // Extract recipient name from Lightning Address for TTS
    const recipientName = lightningAddress.split('@')[0];
    const tts = buildResponse(language, 'success', recipientName, satsNum);

    res.json({
      success: true,
      paymentHash: result.paymentHash,
      status: result.status,
      sats: satsNum,
      lightningAddress,
      message: tts.text,
      tts,
    });

  } catch (err) {
    console.error('[Server] Payment error:', err.message);
    const tts = buildResponse(language, 'error', err.message);
    res.status(500).json({
      success: false,
      error: err.message,
      tts,
    });
  }
});

/**
 * POST /api/contacts
 * Body: { name, lightningAddress }
 * Returns: { success, name, lightningAddress }
 */
app.post('/api/contacts', (req, res) => {
  const { name, lightningAddress } = req.body;
  if (!name || !lightningAddress) {
    return res.status(400).json({ error: 'Missing name or lightningAddress' });
  }
  try {
    const result = saveContact(name, lightningAddress);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * GET /api/contacts
 * Returns: { contacts: { name: lightningAddress, ... } }
 */
app.get('/api/contacts', (req, res) => {
  const contacts = getAllContacts();
  res.json({ contacts });
});

/**
 * GET /api/balance
 * Headers: X-Admin-Key  (or uses LNBITS_ADMIN_KEY from env)
 * Returns: { sats, msats }
 */
app.get('/api/balance', async (req, res) => {
  const adminKey = req.headers['x-admin-key'] || process.env.LNBITS_ADMIN_KEY;
  if (!adminKey) {
    return res.status(400).json({ error: 'No admin key provided' });
  }
  try {
    const balance = await getBalance(adminKey);
    res.json(balance);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/health
 * Quick health check for demo purposes
 */
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    mock: process.env.MOCK_PAYMENTS === 'true',
    lnbitsUrl: process.env.LNBITS_URL || 'https://legend.lnbits.com',
    openai: !!process.env.OPENAI_API_KEY,
    timestamp: new Date().toISOString(),
  });
});

// ── Catch-all: serve index.html for SPA routing ───────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// ── Error handler ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Server] Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ── Start server ──────────────────────────────────────────────
app.listen(PORT, () => {
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║          BoloPay Server Started          ║');
  console.log('╠══════════════════════════════════════════╣');
  console.log(`║  URL:       http://localhost:${PORT}         ║`);
  console.log(`║  Mock mode: ${process.env.MOCK_PAYMENTS === 'true' ? 'ON  (no real payments)' : 'OFF (live LNbits)'}       ║`);
  console.log(`║  OpenAI:    ${process.env.OPENAI_API_KEY ? 'Configured ✓' : 'NOT SET (set OPENAI_API_KEY)'}          ║`);
  console.log(`║  LNbits:    ${(process.env.LNBITS_URL || 'https://legend.lnbits.com').slice(0, 28)}  ║`);
  console.log('╚══════════════════════════════════════════╝\n');
});

module.exports = app;
