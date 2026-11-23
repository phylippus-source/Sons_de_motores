import {
  parseSoundHeader,
  createSyntheticIdleWave,
  createSyntheticRevWave
} from './h_parser.js';
import { EnginePhysics, DEFAULT_ENGINE_CONFIG, clamp } from './physics.js';

const PRESETS = {
  synthetic: {
    label: 'Fallback Sintético',
    idlePath: null,
    revPath: null
  },
  'scania-v8': {
    label: 'Scania V8 (1000 HP)',
    idlePath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/ScaniaV8idle.h',
    revPath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/1000HpScaniaV8rev.h'
  },
  'cat-3408': {
    label: 'CAT 3408 V8',
    idlePath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/3408CatIdle.h',
    revPath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/3408CatRev.h'
  },
  'detroit-8v71': {
    label: 'Detroit 8V71 (Kenworth)',
    idlePath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/1981KenworthW900A_DetroitIdle.h',
    revPath: './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/1981KenworthW900A_DetroitRev.h'
  }
};

const THROTTLE_KEY_RATE_PER_SEC = 70;
const CLIP_LATCH_MS = 250;
const SCOPE_DISPLAY_SAMPLES = 256;

const physics = new EnginePhysics(DEFAULT_ENGINE_CONFIG);

const buffers = {
  idle: createSyntheticIdleWave(),
  rev: createSyntheticRevWave()
};

const heldKeys = new Set();

let audioContext = null;
let workletNode = null;
let audioInitialized = false;

let latestWaveform = new Float32Array(512);
let latestPeakAbs = 0;
let clipLatchUntil = 0;
let scopeHold = false;
let currentBlockSize = 128;
let lastFrameTime = performance.now();

const els = {
  fileWarning: document.getElementById('file-protocol-warning'),
  statusPill: document.getElementById('dsp-status-pill'),
  btnToggleAudio: document.getElementById('btn-toggle-audio'),
  btnToggleEngine: document.getElementById('btn-toggle-engine'),
  presetButtons: Array.from(document.querySelectorAll('[data-preset]')),
  presetFeedback: document.getElementById('preset-feedback'),

  dropzoneIdle: document.getElementById('dropzone-idle'),
  fileIdle: document.getElementById('file-idle'),
  idleName: document.getElementById('idle-name'),
  idleRate: document.getElementById('idle-rate'),
  idleCount: document.getElementById('idle-count'),
  idleDuration: document.getElementById('idle-duration'),
  idleStatus: document.getElementById('idle-status'),

  dropzoneRev: document.getElementById('dropzone-rev'),
  fileRev: document.getElementById('file-rev'),
  revName: document.getElementById('rev-name'),
  revRate: document.getElementById('rev-rate'),
  revCount: document.getElementById('rev-count'),
  revDuration: document.getElementById('rev-duration'),
  revStatus: document.getElementById('rev-status'),

  sliderThrottle: document.getElementById('slider-throttle'),
  valThrottle: document.getElementById('val-throttle'),

  sliderMaxRpm: document.getElementById('slider-max-rpm'),
  valMaxRpm: document.getElementById('val-max-rpm'),
  sliderAcc: document.getElementById('slider-acc'),
  valAcc: document.getElementById('val-acc'),
  sliderDec: document.getElementById('slider-dec'),
  valDec: document.getElementById('val-dec'),
  sliderRevSwitch: document.getElementById('slider-rev-switch'),
  valRevSwitch: document.getElementById('val-rev-switch'),
  sliderIdleEnd: document.getElementById('slider-idle-end'),
  valIdleEnd: document.getElementById('val-idle-end'),
  sliderIdleVol: document.getElementById('slider-idle-vol'),
  valIdleVol: document.getElementById('val-idle-vol'),
  sliderRevVol: document.getElementById('slider-rev-vol'),
  valRevVol: document.getElementById('val-rev-vol'),
  sliderMasterVol: document.getElementById('slider-master-vol'),
  valMasterVol: document.getElementById('val-master-vol'),

  clipIndicator: document.getElementById('clip-indicator'),
  btnScopeHold: document.getElementById('btn-scope-hold'),
  scopeCanvas: document.getElementById('oscilloscope-canvas'),

  telCurrentRpm: document.getElementById('tel-current-rpm'),
  telTargetRpm: document.getElementById('tel-target-rpm'),
  telPitch: document.getElementById('tel-pitch'),
  telDisplayRpm: document.getElementById('tel-display-rpm'),
  telLoad: document.getElementById('tel-load'),
  telPeak: document.getElementById('tel-peak'),
  telCrossfadeText: document.getElementById('tel-crossfade-text'),
  crossfadeIdleBar: document.getElementById('crossfade-idle-bar'),
  crossfadeRevBar: document.getElementById('crossfade-rev-bar')
};

function sendBufferToWorklet(channel, wave) {
  if (!workletNode || !wave) {
    return;
  }
  const copy = new Int8Array(wave.samples);
  workletNode.port.postMessage(
    {
      type: 'loadBuffer',
      channel,
      sampleRate: wave.sampleRate,
      samples: copy.buffer
    },
    [copy.buffer]
  );
}

function sendPhysicsToWorklet(state, immediate = false) {
  if (!workletNode) {
    return;
  }
  workletNode.port.postMessage({
    type: 'physicsState',
    state,
    immediate
  });
}

function renderChannelMetadata(channel, wave, errorText = '') {
  const isIdle = channel === 'idle';
  const nameEl = isIdle ? els.idleName : els.revName;
  const rateEl = isIdle ? els.idleRate : els.revRate;
  const countEl = isIdle ? els.idleCount : els.revCount;
  const durationEl = isIdle ? els.idleDuration : els.revDuration;
  const statusEl = isIdle ? els.idleStatus : els.revStatus;

  if (errorText) {
    statusEl.textContent = errorText;
    statusEl.className = 'channel-status is-error';
    return;
  }

  nameEl.textContent = wave.name;
  nameEl.title = wave.name;
  rateEl.textContent = `${wave.sampleRate} Hz`;
  countEl.textContent = `${wave.sampleCount}`;
  durationEl.textContent = `${wave.durationMs.toFixed(1)} ms`;

  if (wave.warnings.length > 0) {
    statusEl.textContent = wave.warnings.join(' | ');
    statusEl.className = 'channel-status is-warning';
  } else {
    statusEl.textContent = wave.isSynthetic ? 'Onda sintética pronta' : 'Header .h válido';
    statusEl.className = 'channel-status';
  }
}

function applyWaveBuffer(channel, wave) {
  buffers[channel] = wave;
  renderChannelMetadata(channel, wave);
  sendBufferToWorklet(channel, wave);
}

function setPresetFeedback(message, isError = false) {
  els.presetFeedback.textContent = message;
  els.presetFeedback.classList.toggle('is-error', isError);
}

function highlightActivePreset(presetId) {
  for (const btn of els.presetButtons) {
    btn.classList.toggle('is-active', btn.dataset.preset === presetId);
  }
}

async function fetchAndParseHeader(urlPath) {
  const response = await fetch(urlPath);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ao carregar ${urlPath}`);
  }
  const text = await response.text();
  const fileName = urlPath.split('/').pop() || urlPath;
  return parseSoundHeader(text, fileName);
}

async function loadPreset(presetId) {
  const preset = PRESETS[presetId];
  if (!preset) {
    return;
  }

  highlightActivePreset(presetId);

  if (presetId === 'synthetic') {
    applyWaveBuffer('idle', createSyntheticIdleWave());
    applyWaveBuffer('rev', createSyntheticRevWave());
    setPresetFeedback('Fallback sintético carregado nos canais Idle e Rev.');
    return;
  }

  setPresetFeedback(`Carregando preset ${preset.label}...`);
  try {
    const [idleWave, revWave] = await Promise.all([
      fetchAndParseHeader(preset.idlePath),
      fetchAndParseHeader(preset.revPath)
    ]);
    applyWaveBuffer('idle', idleWave);
    applyWaveBuffer('rev', revWave);
    setPresetFeedback(`Preset ${preset.label} carregado com sucesso.`);
  } catch (err) {
    setPresetFeedback(`Falha ao carregar ${preset.label}: ${err.message}`, true);
  }
}

async function loadHeaderFile(channel, file) {
  if (!file) {
    return;
  }
  try {
    const sourceText = await file.text();
    const wave = parseSoundHeader(sourceText, file.name);
    highlightActivePreset('');
    applyWaveBuffer(channel, wave);
    setPresetFeedback(`Arquivo ${file.name} carregado no canal ${channel.toUpperCase()}.`);
  } catch (err) {
    renderChannelMetadata(channel, buffers[channel], err.message);
  }
}

function setupChannelDropzone(channel, dropzoneEl, inputEl) {
  inputEl.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) {
      loadHeaderFile(channel, file);
    }
    inputEl.value = '';
  });

  dropzoneEl.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzoneEl.classList.add('is-dragover');
  });

  dropzoneEl.addEventListener('dragleave', () => {
    dropzoneEl.classList.remove('is-dragover');
  });

  dropzoneEl.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzoneEl.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      loadHeaderFile(channel, file);
    }
  });
}

function updateAudioStatusUi() {
  if (!audioContext || audioContext.state !== 'running') {
    els.btnToggleAudio.textContent = 'Ligar Áudio';
    els.btnToggleAudio.classList.remove('is-running');
    const rateLabel = audioContext ? `${audioContext.sampleRate} Hz (pausado)` : 'Áudio desligado';
    els.statusPill.textContent = `${rateLabel} | Bloco ${currentBlockSize}`;
    return;
  }

  els.btnToggleAudio.textContent = 'Desligar Áudio';
  els.btnToggleAudio.classList.add('is-running');
  els.statusPill.textContent = `${audioContext.sampleRate} Hz | Bloco ${currentBlockSize}`;
}

async function toggleAudio() {
  if (window.location.protocol === 'file:') {
    setPresetFeedback('AudioWorklet requer servidor HTTP local (python -m http.server 8000).', true);
    return;
  }

  try {
    if (!audioInitialized) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioCtx({ latencyHint: 'interactive' });
      await audioContext.audioWorklet.addModule('./src/dsp_processor.js');

      workletNode = new AudioWorkletNode(audioContext, 'diesel-dsp-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
      });

      workletNode.port.onmessage = (event) => {
        handleWorkletTelemetry(event.data);
      };

      workletNode.connect(audioContext.destination);
      sendBufferToWorklet('idle', buffers.idle);
      sendBufferToWorklet('rev', buffers.rev);
      sendPhysicsToWorklet(physics.getState(), true);
      audioInitialized = true;
    }

    if (audioContext.state === 'running') {
      await audioContext.suspend();
    } else {
      await audioContext.resume();
      sendPhysicsToWorklet(physics.getState(), true);
    }
    updateAudioStatusUi();
  } catch (err) {
    setPresetFeedback(`Erro ao iniciar AudioWorklet: ${err.message}`, true);
  }
}

function handleWorkletTelemetry(msg) {
  if (!msg || msg.type !== 'telemetry') {
    return;
  }
  if (!scopeHold && msg.waveform) {
    latestWaveform = msg.waveform;
  }
  if (Number.isFinite(msg.peakAbs)) {
    latestPeakAbs = msg.peakAbs;
  }
  if (msg.clipped) {
    clipLatchUntil = performance.now() + CLIP_LATCH_MS;
  }
  if (Number.isFinite(msg.blockSize) && msg.blockSize !== currentBlockSize) {
    currentBlockSize = msg.blockSize;
    updateAudioStatusUi();
  }
}

function syncConfigUiFromPhysics() {
  const cfg = physics.config;
  els.sliderMaxRpm.value = String(cfg.maxRpmPercentage);
  els.valMaxRpm.textContent = `${Math.round(cfg.maxRpmPercentage)}%`;

  els.sliderAcc.value = String(cfg.acc);
  els.valAcc.textContent = `${cfg.acc}`;

  els.sliderDec.value = String(cfg.dec);
  els.valDec.textContent = `${cfg.dec}`;

  els.sliderRevSwitch.value = String(cfg.revSwitchPoint);
  els.valRevSwitch.textContent = `${Math.round(cfg.revSwitchPoint)}`;

  els.sliderIdleEnd.value = String(cfg.idleEndPoint);
  els.valIdleEnd.textContent = `${Math.round(cfg.idleEndPoint)}`;

  els.sliderIdleVol.value = String(cfg.idleVolumePercentage);
  els.valIdleVol.textContent = `${Math.round(cfg.idleVolumePercentage)}%`;

  els.sliderRevVol.value = String(cfg.revVolumePercentage);
  els.valRevVol.textContent = `${Math.round(cfg.revVolumePercentage)}%`;

  els.sliderMasterVol.value = String(cfg.masterVolumePercentage);
  els.valMasterVol.textContent = `${Math.round(cfg.masterVolumePercentage)}%`;
}

function bindConfigSlider(sliderEl, configKey) {
  sliderEl.addEventListener('input', () => {
    physics.updateConfig({ [configKey]: Number(sliderEl.value) });
    syncConfigUiFromPhysics();
  });
}

function setThrottleUi(percent) {
  const clamped = clamp(percent, 0, 100);
  physics.setThrottlePercent(clamped);
  els.sliderThrottle.value = String(Math.round(clamped));
  els.valThrottle.textContent = `${Math.round(clamped)}%`;
}

function toggleEngineRunning() {
  const nextState = !physics.engineRunning;
  physics.setEngineRunning(nextState);
  els.btnToggleEngine.classList.toggle('is-on', nextState);
  els.btnToggleEngine.innerHTML = nextState
    ? 'Motor: LIGADO <kbd>E</kbd>'
    : 'Motor: PARADO <kbd>E</kbd>';
}

function updateTelemetryUi(state, now) {
  els.telCurrentRpm.textContent = `${Math.round(state.currentRpm)}`;
  els.telTargetRpm.textContent = `${Math.round(state.targetRpm)}`;
  els.telPitch.textContent = `${state.playbackRate.toFixed(2)}×`;
  els.telDisplayRpm.textContent = `${Math.round(state.displayRpm)}`;
  els.telLoad.textContent = `${Math.round(state.engineLoad)}`;

  const peakPercent = Math.round(latestPeakAbs * 100);
  els.telPeak.textContent = `${peakPercent}%`;

  const idlePct = Math.round(state.idleMixWeight * 100);
  const revPct = Math.round(state.revMixWeight * 100);
  els.telCrossfadeText.textContent = `Idle ${idlePct}% | Rev ${revPct}%`;
  els.crossfadeIdleBar.style.width = `${idlePct}%`;
  els.crossfadeRevBar.style.width = `${revPct}%`;

  const isClipping = now < clipLatchUntil;
  els.clipIndicator.classList.toggle('is-clipping', isClipping);
  return isClipping;
}

function findRisingZeroCrossing(waveform) {
  if (!waveform || waveform.length <= SCOPE_DISPLAY_SAMPLES) {
    return 0;
  }
  const searchLimit = waveform.length - SCOPE_DISPLAY_SAMPLES;
  for (let i = 1; i <= searchLimit; i++) {
    if (waveform[i - 1] < 0 && waveform[i] >= 0) {
      return i;
    }
  }
  return 0;
}

function drawOscilloscope(waveform, isClipping) {
  const canvas = els.scopeCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || 640;
  const cssHeight = canvas.clientHeight || 220;
  const targetWidth = Math.round(cssWidth * dpr);
  const targetHeight = Math.round(cssHeight * dpr);

  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }

  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.fillStyle = '#06090f';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const padY = 14;
  const halfSpan = (cssHeight - padY * 2) / 2;
  const midY = cssHeight / 2;

  // Grade sutil vertical
  ctx.strokeStyle = 'rgba(77, 124, 15, 0.25)';
  ctx.lineWidth = 1;
  const vDivs = 8;
  for (let i = 1; i < vDivs; i++) {
    const x = (cssWidth / vDivs) * i;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssHeight);
    ctx.stroke();
  }

  // Linhas de referência +1.0, 0.0, -1.0
  const levels = [
    { val: 1, y: midY - halfSpan, label: '+1.0', alpha: 0.65 },
    { val: 0, y: midY, label: '0.0', alpha: 0.9 },
    { val: -1, y: midY + halfSpan, label: '-1.0', alpha: 0.65 }
  ];

  ctx.font = '11px Cascadia Code, Consolas, monospace';
  for (const lvl of levels) {
    ctx.strokeStyle = `rgba(77, 124, 15, ${lvl.alpha})`;
    ctx.setLineDash(lvl.val === 0 ? [] : [4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, lvl.y);
    ctx.lineTo(cssWidth, lvl.y);
    ctx.stroke();
    ctx.fillStyle = '#84cc16';
    ctx.fillText(lvl.label, 8, lvl.val === -1 ? lvl.y - 4 : lvl.y + 12);
  }
  ctx.setLineDash([]);

  // Forma de onda com trigger de borda de subida
  const startIdx = findRisingZeroCrossing(waveform);
  const count = Math.min(SCOPE_DISPLAY_SAMPLES, waveform.length - startIdx);

  if (count > 1) {
    ctx.strokeStyle = isClipping ? '#ff2a6d' : '#84ff33';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const sample = clamp(waveform[startIdx + i], -1, 1);
      const x = (i / (count - 1)) * cssWidth;
      const y = midY - sample * halfSpan;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  ctx.restore();
}

function handleKeyboardShortcuts() {
  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const isRangeInput =
      event.target instanceof HTMLInputElement && event.target.type === 'range';

    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && isRangeInput) {
      return;
    }

    if (key === 'w' || event.key === 'ArrowUp') {
      event.preventDefault();
      heldKeys.add('up');
    } else if (key === 's' || event.key === 'ArrowDown') {
      event.preventDefault();
      heldKeys.add('down');
    } else if (key === '0' && !event.repeat) {
      setThrottleUi(0);
    } else if (key === 'e' && !event.repeat) {
      toggleEngineRunning();
    }
  });

  window.addEventListener('keyup', (event) => {
    const key = event.key.toLowerCase();
    if (key === 'w' || event.key === 'ArrowUp') {
      heldKeys.delete('up');
    } else if (key === 's' || event.key === 'ArrowDown') {
      heldKeys.delete('down');
    }
  });

  window.addEventListener('blur', () => {
    heldKeys.clear();
  });
}

function tick(now) {
  const dtSeconds = Math.min(0.05, Math.max(0, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  let throttleDelta = 0;
  if (heldKeys.has('up')) throttleDelta += THROTTLE_KEY_RATE_PER_SEC * dtSeconds;
  if (heldKeys.has('down')) throttleDelta -= THROTTLE_KEY_RATE_PER_SEC * dtSeconds;
  if (throttleDelta !== 0) {
    setThrottleUi(physics.throttlePercent + throttleDelta);
  }

  const state = physics.step(dtSeconds);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(state, false);
  } else {
    latestPeakAbs = 0;
  }

  const isClipping = updateTelemetryUi(state, now);
  drawOscilloscope(latestWaveform, isClipping);

  requestAnimationFrame(tick);
}

function init() {
  if (window.location.protocol === 'file:') {
    els.fileWarning.classList.remove('hidden');
  }

  renderChannelMetadata('idle', buffers.idle);
  renderChannelMetadata('rev', buffers.rev);
  syncConfigUiFromPhysics();
  updateAudioStatusUi();

  els.btnToggleAudio.addEventListener('click', toggleAudio);
  els.btnToggleEngine.addEventListener('click', toggleEngineRunning);
  els.btnScopeHold.addEventListener('click', () => {
    scopeHold = !scopeHold;
    els.btnScopeHold.classList.toggle('is-active', scopeHold);
    els.btnScopeHold.textContent = scopeHold ? 'Retomar (Live)' : 'Congelar (Hold)';
  });

  for (const btn of els.presetButtons) {
    btn.addEventListener('click', () => {
      loadPreset(btn.dataset.preset);
    });
  }

  setupChannelDropzone('idle', els.dropzoneIdle, els.fileIdle);
  setupChannelDropzone('rev', els.dropzoneRev, els.fileRev);

  els.sliderThrottle.addEventListener('input', () => {
    setThrottleUi(Number(els.sliderThrottle.value));
  });

  bindConfigSlider(els.sliderMaxRpm, 'maxRpmPercentage');
  bindConfigSlider(els.sliderAcc, 'acc');
  bindConfigSlider(els.sliderDec, 'dec');
  bindConfigSlider(els.sliderRevSwitch, 'revSwitchPoint');
  bindConfigSlider(els.sliderIdleEnd, 'idleEndPoint');
  bindConfigSlider(els.sliderIdleVol, 'idleVolumePercentage');
  bindConfigSlider(els.sliderRevVol, 'revVolumePercentage');
  bindConfigSlider(els.sliderMasterVol, 'masterVolumePercentage');

  handleKeyboardShortcuts();
  requestAnimationFrame(tick);
}

init();
