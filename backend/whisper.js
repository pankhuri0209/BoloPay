// ============================================================
// whisper.js — OpenAI Whisper Speech-to-Text integration
// Accepts audio blobs (webm/wav/mp4) and returns transcription
// + detected language. Handles 90+ languages automatically.
// ============================================================

const OpenAI = require('openai');
const fs = require('fs');
const path = require('path');

// Lazy init — don't throw at require() time when no key is set yet
let _openai = null;
function getClient() {
  if (!_openai) {
    if (!process.env.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY is not set. Add it to your .env file.');
    }
    _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return _openai;
}

/**
 * Transcribe audio file using OpenAI Whisper API.
 *
 * @param {string} filePath - Path to the audio file on disk (webm/wav/mp4/m4a)
 * @param {string} [hint]   - Optional language hint (e.g. 'hi', 'en') to
 *                            improve accuracy; leave undefined for auto-detect
 * @returns {Promise<{ text: string, detectedLanguage: string }>}
 */
async function transcribeAudio(filePath, hint = undefined) {
  console.log(`[Whisper] Transcribing: ${filePath} (hint: ${hint || 'auto'})`);

  try {
    // Open a read stream — Whisper accepts File-like objects via the SDK
    const audioStream = fs.createReadStream(filePath);

    const response = await getClient().audio.transcriptions.create({
      model: 'whisper-1',
      file: audioStream,
      // response_format verbose_json gives us the detected language field
      response_format: 'verbose_json',
      // Pass language hint when we already know it (improves accuracy & speed)
      ...(hint && { language: hint }),
    });

    const text = response.text?.trim() || '';
    // Whisper returns ISO 639-1 codes like "en", "hi", "es"
    const detectedLanguage = response.language || 'en';

    console.log(`[Whisper] Result: "${text}" | Language: ${detectedLanguage}`);
    return { text, detectedLanguage };

  } catch (err) {
    console.error('[Whisper] Transcription error:', err.message);

    // Surface a cleaner error upstream
    throw new Error(`Whisper transcription failed: ${err.message}`);
  }
}

/**
 * Quick check: is an audio file large enough to bother sending?
 * Whisper rejects files < ~100 bytes (silence / corrupt blobs).
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isValidAudioFile(filePath) {
  try {
    const stats = fs.statSync(filePath);
    if (stats.size < 1000) {
      console.warn(`[Whisper] File too small (${stats.size} bytes) — likely silence`);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { transcribeAudio, isValidAudioFile };
