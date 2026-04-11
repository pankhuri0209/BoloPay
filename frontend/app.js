// ============================================================
// app.js — BoloPay Frontend
//
// State machine: IDLE → LISTENING → PROCESSING → CONFIRMING → SENT
//
// Flow:
//  1. User taps mic → MediaRecorder captures audio
//  2. Audio sent to POST /api/transcribe → Whisper STT
//  3. Text sent to POST /api/parse-intent → recipient + sats
//  4. Confirmation card appears + TTS speaks
//  5. User taps mic again → records "yes"/"no"
//  6. POST /api/confirm → decision
//  7. If yes → POST /api/pay → Lightning payment
//  8. Success/error feedback
// ============================================================

// ── State constants ───────────────────────────────────────────
const STATES = {
  IDLE:        'IDLE',
  LISTENING:   'LISTENING',
  PROCESSING:  'PROCESSING',
  CONFIRMING:  'CONFIRMING',
  SENT:        'SENT',
};

// ── App state ─────────────────────────────────────────────────
const state = {
  current:       STATES.IDLE,
  mediaRecorder: null,
  audioChunks:   [],
  detectedLang:  'en',
  pendingPayment: null, // { recipient, sats, lightningAddress, tts }
  history:       [],
};

// ── DOM refs ──────────────────────────────────────────────────
const micBtn          = document.getElementById('micBtn');
const micIcon         = document.getElementById('micIcon');
const spinnerIcon     = document.getElementById('spinnerIcon');
const micRipple       = document.getElementById('micRipple');
const statusText      = document.getElementById('statusText');
const transcriptCard  = document.getElementById('transcriptCard');
const transcriptText  = document.getElementById('transcriptText');
const confirmCard     = document.getElementById('confirmCard');
const confirmTo       = document.getElementById('confirmTo');
const confirmSats     = document.getElementById('confirmSats');
const confirmOriginal = document.getElementById('confirmOriginal');
const fxRow           = document.getElementById('fxRow');
const confirmAddress  = document.getElementById('confirmAddress');
const confirmPromptText = document.getElementById('confirmPromptText');
const resultCard      = document.getElementById('resultCard');
const resultIcon      = document.getElementById('resultIcon');
const resultText      = document.getElementById('resultText');
const resultHash      = document.getElementById('resultHash');
const historyList     = document.getElementById('historyList');
const balanceDisplay  = document.getElementById('balanceDisplay');
const toast           = document.getElementById('toast');
const btnCancel       = document.getElementById('btnCancel');
const btnConfirm      = document.getElementById('btnConfirm');
const contactModal    = document.getElementById('contactModal');
const modalClose      = document.getElementById('modalClose');
const saveContactBtn  = document.getElementById('saveContactBtn');

// ── TTS: Web Speech API ───────────────────────────────────────

/**
 * Speak text aloud using the Web Speech API.
 * @param {string} text  Text to speak
 * @param {string} lang  BCP-47 language code (e.g. 'hi-IN', 'en-US')
 * @returns {Promise}    Resolves when speech ends
 */
function speak(text, lang = 'en-US') {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) {
      console.warn('[TTS] Web Speech API not available');
      resolve();
      return;
    }

    // Cancel any ongoing speech
    window.speechSynthesis.cancel();

    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = lang;
    utt.rate = 0.95;
    utt.pitch = 1.0;
    utt.volume = 1.0;

    utt.onend  = () => { console.log('[TTS] Done:', text); resolve(); };
    utt.onerror = (e) => { console.warn('[TTS] Error:', e); resolve(); };

    // Some browsers need a small delay before speak() works
    setTimeout(() => window.speechSynthesis.speak(utt), 50);
    console.log(`[TTS] Speaking (${lang}): "${text}"`);
  });
}

// ── State Machine ─────────────────────────────────────────────

/**
 * Transition to a new UI state and update visuals accordingly.
 */
function setState(newState) {
  console.log(`[State] ${state.current} → ${newState}`);
  state.current = newState;

  // Reset all button classes
  micBtn.className = 'mic-btn';
  micRipple.classList.remove('pulsing');
  micIcon.classList.remove('hidden');
  spinnerIcon.classList.add('hidden');

  switch (newState) {
    case STATES.IDLE:
      statusText.textContent   = 'Tap to speak';
      statusText.style.color   = 'var(--text-dim)';
      micBtn.setAttribute('aria-label', 'Tap to speak');
      break;

    case STATES.LISTENING:
      micBtn.classList.add('listening');
      micRipple.classList.add('pulsing');
      statusText.textContent   = 'Listening...';
      statusText.style.color   = 'var(--primary)';
      micBtn.setAttribute('aria-label', 'Recording — tap again to stop');
      break;

    case STATES.PROCESSING:
      micBtn.classList.add('processing');
      micIcon.classList.add('hidden');
      spinnerIcon.classList.remove('hidden');
      statusText.textContent   = 'Processing...';
      statusText.style.color   = 'var(--text-dim)';
      break;

    case STATES.CONFIRMING:
      micBtn.classList.add('confirming');
      micRipple.classList.add('pulsing');
      statusText.textContent   = 'Tap mic to say yes/no';
      statusText.style.color   = 'var(--blue)';
      micBtn.setAttribute('aria-label', 'Tap mic and say yes or no');
      break;

    case STATES.SENT:
      // Visual feedback is handled by showResult()
      setTimeout(() => setState(STATES.IDLE), 4000);
      break;
  }
}

// ── MediaRecorder ─────────────────────────────────────────────

/** Start recording microphone audio. */
async function startRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

    // Use webm if supported (best for Whisper), fallback to default
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : '';

    state.mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    state.audioChunks   = [];

    state.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) state.audioChunks.push(e.data);
    };

    state.mediaRecorder.start(100); // collect chunks every 100ms
    console.log('[Mic] Recording started');

  } catch (err) {
    console.error('[Mic] Permission denied or error:', err);
    showToast('Microphone access denied. Please allow mic in browser settings.');
    setState(STATES.IDLE);
  }
}

/** Stop recording and return the audio Blob. */
async function stopRecording() {
  return new Promise((resolve) => {
    if (!state.mediaRecorder) { resolve(null); return; }

    state.mediaRecorder.onstop = () => {
      const mimeType = state.mediaRecorder.mimeType || 'audio/webm';
      const blob = new Blob(state.audioChunks, { type: mimeType });
      console.log(`[Mic] Recording stopped. Blob: ${blob.size} bytes (${mimeType})`);

      // Stop all tracks to release the mic indicator
      state.mediaRecorder.stream.getTracks().forEach(t => t.stop());
      resolve(blob);
    };

    state.mediaRecorder.stop();
  });
}

// ── API calls ─────────────────────────────────────────────────

/** Send audio blob to Whisper and get back transcript. */
async function transcribeAudio(blob) {
  const formData = new FormData();
  // Give Whisper a filename hint for format detection
  const ext = blob.type.includes('webm') ? 'webm' : 'wav';
  formData.append('audio', blob, `recording.${ext}`);
  if (state.detectedLang !== 'en') {
    formData.append('languageHint', state.detectedLang);
  }

  const response = await fetch('/api/transcribe', {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.error || 'Transcription failed');
  }

  return await response.json(); // { text, language }
}

/** Parse transcribed text into a payment intent. */
async function parseIntent(text, language) {
  const response = await fetch('/api/parse-intent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, language }),
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.error || 'Intent parsing failed');
  }

  return await response.json();
}

/** Send the confirmation word to the backend for decision. */
async function checkConfirmation(text) {
  const response = await fetch('/api/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  return await response.json(); // { decision: 'yes'|'no'|'unclear' }
}

/** Execute the Lightning payment. */
async function executePay(lightningAddress, sats) {
  const response = await fetch('/api/pay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lightningAddress, sats }),
  });

  // Don't throw on 500 — parse error and show it nicely
  return await response.json();
}

// ── Main voice flow ───────────────────────────────────────────

/**
 * PHASE 1: Command capture
 * Record audio → transcribe → parse intent → show confirmation card
 */
async function handleCommandPhase() {
  setState(STATES.LISTENING);
  await startRecording();

  // Auto-stop after 6 seconds (user can also tap again to stop early)
  await delay(6000);

  // If still listening (user didn't tap again), stop automatically
  if (state.current === STATES.LISTENING) {
    await finishCommandRecording();
  }
}

async function finishCommandRecording() {
  setState(STATES.PROCESSING);
  const blob = await stopRecording();

  if (!blob || blob.size < 1000) {
    showToast('Nothing recorded. Please try again.');
    setState(STATES.IDLE);
    return;
  }

  try {
    // 1. Whisper STT
    console.log('[Flow] Transcribing...');
    const { text, language } = await transcribeAudio(blob);
    state.detectedLang = language || 'en';

    transcriptText.textContent = text;
    transcriptCard.style.opacity = '1';

    if (!text.trim()) {
      await speak("I didn't catch that. Please try again.", 'en-US');
      setState(STATES.IDLE);
      return;
    }

    // 2. Parse intent
    console.log('[Flow] Parsing intent...');
    const intent = await parseIntent(text, language);
    console.log('[Flow] Intent:', intent);

    if (!intent.contactFound || !intent.sats) {
      // Speak the not-found / error message and go back to idle
      if (intent.tts) await speak(intent.tts.text, intent.tts.lang);
      else await speak('Contact not found. Please add them first.', 'en-US');
      setState(STATES.IDLE);
      return;
    }

    // 3. Store pending payment details
    state.pendingPayment = intent;

    // 4. Show confirmation card
    showConfirmCard(intent);

    // 5. Speak the confirmation prompt
    if (intent.tts) {
      await speak(intent.tts.text, intent.tts.lang);
    }

    setState(STATES.CONFIRMING);

  } catch (err) {
    console.error('[Flow] Command phase error:', err);
    await speak('Something went wrong. Please try again.', 'en-US');
    setState(STATES.IDLE);
  }
}

/**
 * PHASE 2: Confirmation capture
 * Record audio → transcribe → check yes/no → pay or cancel
 */
async function handleConfirmPhase() {
  setState(STATES.LISTENING);

  // Override status text for confirmation context
  statusText.textContent = 'Say yes or no...';

  await startRecording();
  await delay(4000); // shorter window for yes/no

  if (state.current === STATES.LISTENING) {
    await finishConfirmRecording();
  }
}

async function finishConfirmRecording() {
  setState(STATES.PROCESSING);
  const blob = await stopRecording();

  if (!blob || blob.size < 500) {
    await speak('I didn\'t hear you. Say yes to confirm or no to cancel.', 'en-US');
    setState(STATES.CONFIRMING);
    return;
  }

  try {
    // Transcribe the yes/no response
    const { text } = await transcribeAudio(blob);
    console.log('[Flow] Confirmation response:', text);
    transcriptText.textContent = `"${text}"`;

    // Check decision
    const { decision } = await checkConfirmation(text);
    console.log('[Flow] Decision:', decision);

    if (decision === 'yes') {
      await processPayment();
    } else if (decision === 'no') {
      await speak(getCancelledMessage(), getLangCode());
      cancelPayment();
    } else {
      // Unclear — ask again
      await speak('I didn\'t catch that. Say yes or no.', 'en-US');
      setState(STATES.CONFIRMING);
    }

  } catch (err) {
    console.error('[Flow] Confirm phase error:', err);
    cancelPayment();
  }
}

/** Execute the pending Lightning payment. */
async function processPayment() {
  setState(STATES.PROCESSING);
  const { lightningAddress, sats, recipient } = state.pendingPayment;

  try {
    console.log(`[Flow] Paying ${sats} sats → ${lightningAddress}`);
    const result = await executePay(lightningAddress, sats);

    if (result.success) {
      // Add to history
      addToHistory({
        recipient,
        sats,
        status: 'success',
        paymentHash: result.paymentHash,
        timestamp: new Date(),
      });

      showResult(true, result.message || `Sent ${sats.toLocaleString()} sats to ${recipient}!`, result.paymentHash);
      if (result.tts) await speak(result.tts.text, result.tts.lang);
      refreshBalance();
      setState(STATES.SENT);
    } else {
      addToHistory({ recipient, sats, status: 'failed', timestamp: new Date() });
      showResult(false, result.error || 'Payment failed');
      await speak('Payment failed. Please try again.', 'en-US');
      setState(STATES.SENT);
    }
  } catch (err) {
    console.error('[Flow] Payment error:', err);
    showResult(false, err.message);
    setState(STATES.SENT);
  }
}

// ── Mic button click handler ──────────────────────────────────

micBtn.addEventListener('click', async () => {
  switch (state.current) {
    case STATES.IDLE:
      // Clear previous results
      hideResult();
      confirmCard.classList.add('hidden');
      await handleCommandPhase();
      break;

    case STATES.LISTENING:
      // User taps again to stop recording early
      if (state.pendingPayment) {
        await finishConfirmRecording();
      } else {
        await finishCommandRecording();
      }
      break;

    case STATES.CONFIRMING:
      await handleConfirmPhase();
      break;

    case STATES.PROCESSING:
      // Ignore taps while processing
      showToast('Processing... please wait');
      break;
  }
});

// ── Manual confirm/cancel buttons ────────────────────────────

btnConfirm.addEventListener('click', async () => {
  if (state.current !== STATES.CONFIRMING) return;
  await processPayment();
});

btnCancel.addEventListener('click', async () => {
  await speak(getCancelledMessage(), getLangCode());
  cancelPayment();
});

function cancelPayment() {
  state.pendingPayment = null;
  confirmCard.classList.add('hidden');
  transcriptText.textContent = 'Cancelled.';
  setState(STATES.IDLE);
}

// ── UI helpers ────────────────────────────────────────────────

function showConfirmCard(intent) {
  confirmTo.textContent      = capitalise(intent.recipient);
  confirmSats.textContent    = `${intent.sats.toLocaleString()} sats`;
  confirmAddress.textContent = intent.lightningAddress;

  if (intent.currency !== 'SATS' && intent.currency !== 'BTC') {
    confirmOriginal.textContent = `${intent.amount} ${intent.currency}`;
    fxRow.style.display = 'flex';
  } else {
    fxRow.style.display = 'none';
  }

  confirmCard.classList.remove('hidden');
  resultCard.classList.add('hidden');
}

function showResult(success, message, hash = '') {
  resultCard.classList.remove('hidden', 'success-card', 'error-card');
  resultCard.classList.add(success ? 'success-card' : 'error-card');
  resultIcon.textContent = success ? '✓' : '✗';
  resultText.textContent = message;
  resultHash.textContent = hash ? `Hash: ${hash.slice(0, 16)}...` : '';
  confirmCard.classList.add('hidden');
}

function hideResult() {
  resultCard.classList.add('hidden');
}

function addToHistory({ recipient, sats, status, paymentHash, timestamp }) {
  state.history.unshift({ recipient, sats, status, paymentHash, timestamp });
  if (state.history.length > 5) state.history.pop();
  renderHistory();
}

function renderHistory() {
  if (state.history.length === 0) {
    historyList.innerHTML = '<li class="history-empty">No payments yet. Say your first command!</li>';
    return;
  }

  historyList.innerHTML = state.history.map(tx => `
    <li class="history-item">
      <div class="history-item-left">
        <span class="history-recipient">${capitalise(tx.recipient)}</span>
        <span class="history-time">${formatTime(tx.timestamp)}</span>
      </div>
      <div style="display:flex;align-items:center">
        <span class="history-amount">${tx.sats.toLocaleString()} sats</span>
        <span class="history-status ${tx.status}">${tx.status}</span>
      </div>
    </li>
  `).join('');
}

async function refreshBalance() {
  try {
    const res = await fetch('/api/balance');
    if (!res.ok) return;
    const { sats } = await res.json();
    balanceDisplay.textContent = `${sats.toLocaleString()} sats`;
  } catch {
    // Balance display is non-critical; fail silently
  }
}

// Toast notification
let toastTimer = null;
function showToast(message, duration = 3000) {
  toast.textContent = message;
  toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), duration);
}

// ── Contact Modal ─────────────────────────────────────────────

function openContactModal() {
  contactModal.classList.remove('hidden');
}

function closeContactModal() {
  contactModal.classList.add('hidden');
  document.getElementById('contactName').value = '';
  document.getElementById('contactAddress').value = '';
}

modalClose.addEventListener('click', closeContactModal);

contactModal.addEventListener('click', (e) => {
  if (e.target === contactModal) closeContactModal();
});

saveContactBtn.addEventListener('click', async () => {
  const name    = document.getElementById('contactName').value.trim();
  const address = document.getElementById('contactAddress').value.trim();

  if (!name || !address) {
    showToast('Please fill in both fields.');
    return;
  }

  try {
    const res = await fetch('/api/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, lightningAddress: address }),
    });

    if (!res.ok) throw new Error((await res.json()).error);

    showToast(`Contact "${name}" saved!`);
    closeContactModal();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

// ── Demo mode: click tip chips ────────────────────────────────

/**
 * Simulates a full demo flow from a pre-written command string.
 * Bypasses microphone — useful for live demos without noise.
 */
async function demoCommand(chipEl) {
  // Extract text from the chip (strip surrounding quotes)
  const raw = chipEl.textContent.trim().replace(/^[""]|[""]$/g, '');
  console.log('[Demo] Running demo command:', raw);

  hideResult();
  confirmCard.classList.add('hidden');
  transcriptText.textContent = raw;
  transcriptCard.style.opacity = '1';

  setState(STATES.PROCESSING);

  try {
    const intent = await parseIntent(raw, 'en');
    console.log('[Demo] Intent:', intent);

    if (!intent.contactFound || !intent.sats) {
      if (intent.tts) await speak(intent.tts.text, intent.tts.lang);
      else showToast('Contact not found. Add them using the + button.');
      setState(STATES.IDLE);
      return;
    }

    state.pendingPayment = intent;
    showConfirmCard(intent);

    if (intent.tts) await speak(intent.tts.text, intent.tts.lang);
    setState(STATES.CONFIRMING);

  } catch (err) {
    console.error('[Demo] Error:', err);
    showToast(err.message);
    setState(STATES.IDLE);
  }
}

// ── Utilities ─────────────────────────────────────────────────

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

function capitalise(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatTime(date) {
  if (!date) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getLangCode() {
  const map = { hi: 'hi-IN', en: 'en-US', es: 'es-ES', fr: 'fr-FR' };
  return map[state.detectedLang] || 'en-US';
}

function getCancelledMessage() {
  const msgs = { hi: 'Payment cancel kar diya.', en: 'Payment cancelled.', es: 'Pago cancelado.' };
  return msgs[state.detectedLang] || msgs.en;
}

// ── Boot ──────────────────────────────────────────────────────

(async function init() {
  console.log('[BoloPay] Initialising...');

  // Load initial balance
  refreshBalance();

  // Warm up TTS engine (Chrome needs a user gesture first — handled above)
  window.speechSynthesis?.getVoices();

  // Check API health
  try {
    const health = await fetch('/api/health').then(r => r.json());
    console.log('[BoloPay] Server health:', health);
    if (health.mock) {
      showToast('Demo mode: mock payments active', 5000);
    }
  } catch {
    showToast('Cannot reach server. Is it running?', 6000);
  }

  setState(STATES.IDLE);
  console.log('[BoloPay] Ready.');
})();

// ── Expose to HTML onclick attributes ─────────────────────────
window.app = { demoCommand, openContactModal };
