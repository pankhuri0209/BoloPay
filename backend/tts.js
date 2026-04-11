// ============================================================
// tts.js — Text-to-speech response builder
//
// Builds the text strings that the frontend will speak aloud
// using the Web Speech API (SpeechSynthesis).
//
// Supports: English (en), Hindi (hi), Spanish (es), French (fr),
//           Portuguese (pt), Japanese (ja), Arabic (ar)
//
// The frontend reads the returned { text, lang } and calls:
//   const utt = new SpeechSynthesisUtterance(text);
//   utt.lang = lang;
//   speechSynthesis.speak(utt);
// ============================================================

// ── Language code mapping ──────────────────────────────────────
// Maps Whisper's ISO 639-1 codes → BCP-47 locale codes for
// the Web Speech API. Falls back to en-US.
const LANG_MAP = {
  en: 'en-US',
  hi: 'hi-IN',
  es: 'es-ES',
  fr: 'fr-FR',
  pt: 'pt-BR',
  ja: 'ja-JP',
  ar: 'ar-SA',
  de: 'de-DE',
  zh: 'zh-CN',
};

// ── Response templates ─────────────────────────────────────────
// Each language key contains a set of template functions.
// All templates receive plain values — no HTML escaping needed.

const RESPONSES = {
  en: {
    listening:   ()           => "I'm listening. Say your payment command.",
    confirm:     (name, sats) => `Send ${sats.toLocaleString()} satoshis to ${name}. Say yes to confirm.`,
    confirmFX:   (name, sats, origAmt, origCurr) =>
                               `Send ${sats.toLocaleString()} satoshis to ${name} (${origAmt} ${origCurr}). Say yes to confirm.`,
    success:     (name, sats) => `Sent ${sats.toLocaleString()} satoshis to ${name}. Done!`,
    cancelled:   ()           => "Payment cancelled.",
    error:       (msg)        => `Something went wrong. ${msg || 'Please try again.'}`,
    notFound:    (name)       => `I couldn't find a contact named ${name}. Please add them first.`,
    largeAmount: (limit)      => `Large payment detected. Please say your PIN to confirm.`,
    pinPrompt:   ()           => "Please say your 4-word PIN phrase.",
    pinWrong:    ()           => "Incorrect PIN. Payment cancelled.",
    balance:     (sats)       => `Your balance is ${sats.toLocaleString()} satoshis.`,
    noSpeech:    ()           => "I didn't catch that. Please try again.",
    contactSaved:(name)       => `Contact ${name} has been saved.`,
  },

  hi: {
    listening:   ()           => "Bol dijiye. Kise paisa bhejna hai?",
    confirm:     (name, sats) => `${name} ko ${sats.toLocaleString()} satoshi bhejein? Haan bolein confirm karne ke liye.`,
    confirmFX:   (name, sats, origAmt, origCurr) =>
                               `${name} ko ${sats.toLocaleString()} satoshi bhejein (${origAmt} ${origCurr})? Haan bolein.`,
    success:     (name, sats) => `${name} ko ${sats.toLocaleString()} satoshi bhej diye. Ho gaya!`,
    cancelled:   ()           => "Payment cancel kar diya.",
    error:       (msg)        => `Kuch galat hua. ${msg || 'Phir koshish karein.'}`,
    notFound:    (name)       => `${name} naam ka contact nahi mila. Pehle add karein.`,
    largeAmount: (limit)      => `Bada payment hai. PIN bolein confirm karne ke liye.`,
    pinPrompt:   ()           => "Apna 4 shabd wala PIN bolein.",
    pinWrong:    ()           => "Galat PIN. Payment cancel.",
    balance:     (sats)       => `Aapka balance ${sats.toLocaleString()} satoshi hai.`,
    noSpeech:    ()           => "Samajh nahi aaya. Dobara bolein.",
    contactSaved:(name)       => `${name} ka contact save ho gaya.`,
  },

  es: {
    listening:   ()           => "Te escucho. Di tu comando de pago.",
    confirm:     (name, sats) => `¿Enviar ${sats.toLocaleString()} satoshis a ${name}? Di sí para confirmar.`,
    confirmFX:   (name, sats, origAmt, origCurr) =>
                               `¿Enviar ${sats.toLocaleString()} satoshis a ${name} (${origAmt} ${origCurr})? Di sí.`,
    success:     (name, sats) => `Enviado ${sats.toLocaleString()} satoshis a ${name}. ¡Listo!`,
    cancelled:   ()           => "Pago cancelado.",
    error:       (msg)        => `Algo salió mal. ${msg || 'Inténtalo de nuevo.'}`,
    notFound:    (name)       => `No encontré contacto con nombre ${name}.`,
    largeAmount: ()           => "Pago grande detectado. Di tu PIN para confirmar.",
    pinWrong:    ()           => "PIN incorrecto. Pago cancelado.",
    balance:     (sats)       => `Tu saldo es ${sats.toLocaleString()} satoshis.`,
    noSpeech:    ()           => "No te entendí. Por favor repite.",
    contactSaved:(name)       => `Contacto ${name} guardado.`,
  },

  fr: {
    listening:   ()           => "Je vous écoute. Dites votre commande de paiement.",
    confirm:     (name, sats) => `Envoyer ${sats.toLocaleString()} satoshis à ${name} ? Dites oui pour confirmer.`,
    success:     (name, sats) => `${sats.toLocaleString()} satoshis envoyés à ${name}. Fait !`,
    cancelled:   ()           => "Paiement annulé.",
    error:       (msg)        => `Une erreur est survenue. ${msg || 'Réessayez.'}`,
    noSpeech:    ()           => "Je n'ai pas compris. Veuillez réessayer.",
  },
};

// ── Helper functions ──────────────────────────────────────────

/**
 * Get the BCP-47 locale code for a Whisper language code.
 * @param {string} whisperLang  e.g. 'hi', 'en', 'es'
 * @returns {string}            e.g. 'hi-IN', 'en-US'
 */
function getLangCode(whisperLang) {
  return LANG_MAP[whisperLang] || 'en-US';
}

/**
 * Get a TTS template function for a language, falling back to English.
 * @param {string} lang    Whisper language code
 * @param {string} key     Template key (e.g. 'confirm', 'success')
 * @returns {Function}
 */
function getTemplate(lang, key) {
  const langTemplates  = RESPONSES[lang]  || RESPONSES['en'];
  const enTemplates    = RESPONSES['en'];
  return langTemplates[key] || enTemplates[key] || (() => `${key} message`);
}

/**
 * Build a TTS response object.
 *
 * @param {string} lang    Whisper language code ('en', 'hi', 'es', ...)
 * @param {string} key     Template key
 * @param {...*}   args    Arguments passed to the template function
 * @returns {{ text: string, lang: string }}
 */
function buildResponse(lang, key, ...args) {
  const fn   = getTemplate(lang, key);
  const text = fn(...args);
  const bcp  = getLangCode(lang);
  console.log(`[TTS] [${bcp}] ${key}: "${text}"`);
  return { text, lang: bcp };
}

// ── Confirmation word detection ───────────────────────────────

const CONFIRM_WORDS = {
  positive: ['yes', 'yeah', 'yep', 'yup', 'correct', 'confirm', 'send', 'ok', 'okay', 'sure',
             'haan', 'ha', 'han', 'theek hai', 'theek', 'bhejo', 'sahi', 'bilkul',
             'sí', 'si', 'oui', 'ja', 'sim', 'はい', 'نعم'],
  negative: ['no', 'nope', 'cancel', 'stop', 'abort', 'nah',
             'nahi', 'nahin', 'mat bhejo', 'mat',
             'no', 'non', 'nein', 'não', 'いいえ', 'لا'],
};

/**
 * Determine whether a transcribed response is a confirmation or denial.
 *
 * @param {string} text  Transcribed response
 * @returns {'yes' | 'no' | 'unclear'}
 */
function detectConfirmation(text) {
  const lower = text.toLowerCase().trim();

  for (const word of CONFIRM_WORDS.positive) {
    if (lower.includes(word)) {
      console.log(`[TTS] Confirmation detected: "${lower}" → YES`);
      return 'yes';
    }
  }

  for (const word of CONFIRM_WORDS.negative) {
    if (lower.includes(word)) {
      console.log(`[TTS] Cancellation detected: "${lower}" → NO`);
      return 'no';
    }
  }

  console.log(`[TTS] Unclear response: "${lower}"`);
  return 'unclear';
}

module.exports = {
  buildResponse,
  getLangCode,
  detectConfirmation,
  RESPONSES,
};
