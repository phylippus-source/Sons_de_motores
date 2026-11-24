import { parseSoundHeader, createSyntheticSoundPack } from './h_parser.js?v=2.2';
import {
  EnginePhysics,
  DEFAULT_ENGINE_CONFIG,
  ENGINE_STATE,
  clamp
} from './physics.js?v=2.2';
import { hardClipSample, softClipSample } from './dsp_engine.js?v=2.2';

const SOUNDS_BASE = './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/';
const CHANNEL_NAMES = [
  'idle',
  'rev',
  'start',
  'knock',
  'wastegate',
  'airBrake',
  'parkingBrake',
  'horn'
];

const PRESETS = {
  synthetic: {
    label: 'Fallback Sintético',
    files: null,
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 290,
      idleVolumePercentage: 80,
      revVolumePercentage: 80,
      startVolumePercentage: 140,
      dieselKnockVolumePercentage: 400,
      dieselKnockInterval: 8,
      dieselKnockAdaptiveVolumePercentage: 30,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8',
      wastegateVolumePercentage: 250,
      brakeVolumePercentage: 150,
      parkingBrakeVolumePercentage: 150,
      hornVolumePercentage: 120
    }
  },
  'scania-v8': {
    label: 'Scania V8 (1000 HP)',
    files: {
      idle: 'ScaniaV8idle.h',
      rev: '1000HpScaniaV8rev.h',
      start: 'ScaniaV8start.h',
      knock: 'ScaniaV8knockExtreme.h',
      wastegate: '1000HpScaniaV8wastegate.h',
      airBrake: 'TruckAirBrakes2.h',
      parkingBrake: 'ParkingBrake.h',
      horn: 'ScaniaV8trainHorn.h'
    },
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 290,
      idleVolumePercentage: 80,
      revVolumePercentage: 80,
      startVolumePercentage: 140,
      dieselKnockVolumePercentage: 400,
      dieselKnockInterval: 8,
      dieselKnockAdaptiveVolumePercentage: 30,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8',
      wastegateVolumePercentage: 250,
      brakeVolumePercentage: 150,
      parkingBrakeVolumePercentage: 150,
      hornVolumePercentage: 120
    }
  },
  'cat-3408': {
    label: 'CAT 3408 V8',
    files: {
      idle: '3408CatIdle.h',
      rev: '3408CatRev.h',
      start: 'Cat3408Start.h',
      knock: 'CaboverCATknock.h',
      wastegate: 'UnimogU1000TurboWastegate.h',
      airBrake: 'TruckAirBrakes2.h',
      parkingBrake: 'ParkingBrake.h',
      horn: 'CaboverCAThorn.h'
    },
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 350,
      idleVolumePercentage: 70,
      revVolumePercentage: 100,
      startVolumePercentage: 180,
      dieselKnockVolumePercentage: 700,
      dieselKnockInterval: 4,
      dieselKnockAdaptiveVolumePercentage: 50,
      dieselKnockStartPoint: 110,
      knockCylinderMode: 'V8',
      wastegateVolumePercentage: 200,
      brakeVolumePercentage: 150,
      parkingBrakeVolumePercentage: 150,
      hornVolumePercentage: 200
    }
  },
  'detroit-8v71': {
    label: 'Detroit 8V71 (Kenworth)',
    files: {
      idle: '1981KenworthW900A_DetroitIdle.h',
      rev: '1981KenworthW900A_DetroitRev.h',
      start: '1981KenworthW900A_DetroitStart.h',
      knock: '1981KenworthW900A_DetroitKnock2.h',
      wastegate: 'UnimogU1000TurboWastegate.h',
      airBrake: 'TruckAirBrakes2.h',
      parkingBrake: 'ParkingBrake.h',
      horn: 'CaboverCAThorn.h'
    },
    config: {
      acc: 3,
      dec: 1,
      maxRpmPercentage: 350,
      idleVolumePercentage: 70,
      revVolumePercentage: 150,
      startVolumePercentage: 180,
      dieselKnockVolumePercentage: 400,
      dieselKnockInterval: 4,
      dieselKnockAdaptiveVolumePercentage: 50,
      dieselKnockStartPoint: 110,
      knockCylinderMode: 'V8',
      wastegateVolumePercentage: 10,
      brakeVolumePercentage: 150,
      parkingBrakeVolumePercentage: 150,
      hornVolumePercentage: 200
    }
  }
};

const STATE_LABELS = {
  [ENGINE_STATE.OFF]: 'OFF',
  [ENGINE_STATE.STARTING]: 'PARTIDA...',
  [ENGINE_STATE.RUNNING]: 'RODANDO',
  [ENGINE_STATE.STOPPING]: 'DESLIGANDO...',
  [ENGINE_STATE.PARKING_BRAKE]: 'FREIO ESTAC.'
};

const THROTTLE_KEY_RATE_PER_SEC = 70;
const CLIP_LATCH_MS = 250;
const SCOPE_DISPLAY_SAMPLES = 256;
const WORKLET_VERSION = '2.2';

const physics = new EnginePhysics(DEFAULT_ENGINE_CONFIG, {
  initialState: ENGINE_STATE.OFF
});

let buffers = createSyntheticSoundPack();

const heldKeys = new Set();

let audioContext = null;
let workletNode = null;
let audioInitialized = false;
let audioInitPromise = null;

let latestWaveform = new Float32Array(512);
let latestPrePeakAbs = 0;
let latestPostPeakAbs = 0;
let latestClipCount = 0;
let latestActiveSounds = {};
let clipLatchUntil = 0;
let scopeHold = false;
let currentBlockSize = 128;
let lastFrameTime = performance.now();

const els = {
  fileWarning: document.getElementById('file-protocol-warning'),
  statusPill: document.getElementById('dsp-status-pill'),
  engineStatePill: document.getElementById('engine-state-pill'),
  btnToggleAudio: document.getElementById('btn-toggle-audio'),
  btnToggleEngine: document.getElementById('btn-toggle-engine'),
  presetButtons: Array.from(document.querySelectorAll('[data-preset]')),
  presetFeedback: document.getElementById('preset-feedback'),

  idleName: document.getElementById('idle-name'),
  idleRate: document.getElementById('idle-rate'),
  idleCount: document.getElementById('idle-count'),
  idleDuration: document.getElementById('idle-duration'),
  idleStatus: document.getElementById('idle-status'),

  revName: document.getElementById('rev-name'),
  revRate: document.getElementById('rev-rate'),
  revCount: document.getElementById('rev-count'),
  revDuration: document.getElementById('rev-duration'),
  revStatus: document.getElementById('rev-status'),
  hornLoopBadge: document.getElementById('horn-loop-badge'),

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

  btnHorn: document.getElementById('btn-horn'),
  btnAirBrake: document.getElementById('btn-air-brake'),
  btnWastegate: document.getElementById('btn-wastegate'),
  btnParkingBrake: document.getElementById('btn-parking-brake'),

  selectKnockMode: document.getElementById('select-knock-mode'),
  sliderKnockVol: document.getElementById('slider-knock-vol'),
  valKnockVol: document.getElementById('val-knock-vol'),
  sliderKnockInterval: document.getElementById('slider-knock-interval'),
  valKnockInterval: document.getElementById('val-knock-interval'),
  sliderKnockAdaptive: document.getElementById('slider-knock-adaptive'),
  valKnockAdaptive: document.getElementById('val-knock-adaptive'),
  sliderKnockStart: document.getElementById('slider-knock-start'),
  valKnockStart: document.getElementById('val-knock-start'),

  btnClipHard: document.getElementById('btn-clip-hard'),
  btnClipSoft: document.getElementById('btn-clip-soft'),
  sliderClipDrive: document.getElementById('slider-clip-drive'),
  valClipDrive: document.getElementById('val-clip-drive'),

  clipIndicator: document.getElementById('clip-indicator'),
  clipIndicatorLabel: document.getElementById('clip-indicator-label'),
  btnScopeHold: document.getElementById('btn-scope-hold'),
  scopeCanvas: document.getElementById('oscilloscope-canvas'),
  soundPills: Array.from(document.querySelectorAll('[data-sound]')),

  telCurrentRpm: document.getElementById('tel-current-rpm'),
  telTargetRpm: document.getElementById('tel-target-rpm'),
  telPitch: document.getElementById('tel-pitch'),
  telDisplayRpm: document.getElementById('tel-display-rpm'),
  telLoad: document.getElementById('tel-load'),
  telPeak: document.getElementById('tel-peak'),
  telClipCount: document.getElementById('tel-clip-count'),
  telCrossfadeText: document.getElementById('tel-crossfade-text'),
  crossfadeIdleBar: document.getElementById('crossfade-idle-bar'),
  crossfadeRevBar: document.getElementById('crossfade-rev-bar')
};

function syncDurationsToPhysics() {
  physics.setEventDurations({
    startSeconds: buffers.start.durationMs / 1000,
    parkingBrakeSeconds: buffers.parkingBrake.durationMs / 1000
  });
}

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
      loopEnabled: Boolean(wave.loopEnabled),
      loopBegin: wave.loopBegin || 0,
      loopEnd: wave.loopEnd || 0,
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
  if (channel === 'idle' || channel === 'rev') {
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
    return;
  }

  const metaEl = document.getElementById(`${channel}-meta`);
  const statusEl = document.getElementById(`${channel}-status`);
  if (!metaEl || !statusEl) {
    return;
  }

  if (errorText) {
    statusEl.textContent = errorText;
    statusEl.className = 'mini-status is-error';
    return;
  }

  metaEl.textContent = wave.name;
  metaEl.title = wave.name;
  if (channel === 'horn' && els.hornLoopBadge) {
    els.hornLoopBadge.classList.toggle('hidden', !wave.loopEnabled);
  }

  if (wave.warnings.length > 0) {
    statusEl.textContent = wave.warnings[0];
    statusEl.className = 'mini-status is-warning';
  } else {
    statusEl.textContent = `${wave.sampleRate} Hz · ${wave.durationMs.toFixed(0)} ms`;
    statusEl.className = 'mini-status';
  }
}

function applyWaveBuffer(channel, wave) {
  buffers[channel] = wave;
  renderChannelMetadata(channel, wave);
  sendBufferToWorklet(channel, wave);
  if (channel === 'start' || channel === 'parkingBrake') {
    syncDurationsToPhysics();
  }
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
    buffers = createSyntheticSoundPack();
    for (const ch of CHANNEL_NAMES) {
      applyWaveBuffer(ch, buffers[ch]);
    }
    physics.updateConfig(preset.config);
    syncConfigUiFromPhysics();
    setPresetFeedback('Pacote completo de fallback sintético carregado (8 canais).');
    return;
  }

  setPresetFeedback(`Carregando preset ${preset.label} (8 canais)...`);
  try {
    const entries = await Promise.all(
      CHANNEL_NAMES.map(async (ch) => {
        const wave = await fetchAndParseHeader(`${SOUNDS_BASE}${preset.files[ch]}`);
        return [ch, wave];
      })
    );
    for (const [ch, wave] of entries) {
      applyWaveBuffer(ch, wave);
    }
    physics.updateConfig(preset.config);
    syncConfigUiFromPhysics();
    setPresetFeedback(`Preset ${preset.label} carregado com 8 canais reais (.h).`);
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
    setPresetFeedback(`Arquivo ${file.name} carregado no canal ${channel}.`);
  } catch (err) {
    renderChannelMetadata(channel, buffers[channel], err.message);
  }
}

function setupChannelDropzone(channel, dropzoneEl, inputEl) {
  if (!dropzoneEl || !inputEl) {
    return;
  }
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

async function ensureAudioRunning() {
  if (window.location.protocol === 'file:') {
    setPresetFeedback('AudioWorklet requer servidor HTTP local (python -m http.server 8000).', true);
    return false;
  }

  if (audioInitPromise) {
    await audioInitPromise;
  }

  if (!audioInitialized) {
    audioInitPromise = (async () => {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioCtx({ latencyHint: 'interactive' });
      await audioContext.audioWorklet.addModule(`./src/dsp_processor.js?v=${WORKLET_VERSION}`);

      workletNode = new AudioWorkletNode(audioContext, 'diesel-dsp-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
      });

      workletNode.port.onmessage = (event) => {
        handleWorkletTelemetry(event.data);
      };

      workletNode.connect(audioContext.destination);
      for (const ch of CHANNEL_NAMES) {
        sendBufferToWorklet(ch, buffers[ch]);
      }
      sendPhysicsToWorklet(physics.getState(), true);
      audioInitialized = true;
    })();
    try {
      await audioInitPromise;
    } catch (err) {
      if (audioContext) {
        audioContext.close().catch(() => {});
        audioContext = null;
      }
      workletNode = null;
      audioInitialized = false;
      throw err;
    } finally {
      audioInitPromise = null;
    }
  }

  if (audioContext && audioContext.state !== 'running') {
    await audioContext.resume();
    sendPhysicsToWorklet(physics.getState(), true);
  }
  updateAudioStatusUi();
  return true;
}

async function toggleAudio() {
  try {
    if (audioContext && audioContext.state === 'running') {
      await audioContext.suspend();
      updateAudioStatusUi();
      return;
    }
    await ensureAudioRunning();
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
    latestPrePeakAbs = msg.peakAbs;
  }
  if (Number.isFinite(msg.postClipPeakAbs)) {
    latestPostPeakAbs = msg.postClipPeakAbs;
  }
  if (Number.isFinite(msg.clipCount)) {
    latestClipCount = msg.clipCount;
  }
  if (msg.activeSounds) {
    latestActiveSounds = msg.activeSounds;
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

  els.selectKnockMode.value = cfg.knockCylinderMode;
  els.sliderKnockVol.value = String(cfg.dieselKnockVolumePercentage);
  els.valKnockVol.textContent = `${Math.round(cfg.dieselKnockVolumePercentage)}%`;

  els.sliderKnockInterval.value = String(cfg.dieselKnockInterval);
  els.valKnockInterval.textContent = `${cfg.dieselKnockInterval}`;

  els.sliderKnockAdaptive.value = String(cfg.dieselKnockAdaptiveVolumePercentage);
  els.valKnockAdaptive.textContent = `${Math.round(cfg.dieselKnockAdaptiveVolumePercentage)}%`;

  els.sliderKnockStart.value = String(cfg.dieselKnockStartPoint);
  els.valKnockStart.textContent = `${Math.round(cfg.dieselKnockStartPoint)}`;

  els.btnClipHard.classList.toggle('is-active', cfg.clipMode === 'hard');
  els.btnClipSoft.classList.toggle('is-active', cfg.clipMode === 'soft');
  els.sliderClipDrive.value = String(cfg.clipDrive);
  els.valClipDrive.textContent = `${cfg.clipDrive.toFixed(2)}×`;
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

async function handleIgnitionToggle() {
  const wantsStart =
    physics.engineState === ENGINE_STATE.OFF ||
    physics.engineState === ENGINE_STATE.PARKING_BRAKE ||
    physics.engineState === ENGINE_STATE.STOPPING;

  if (wantsStart) {
    await ensureAudioRunning().catch((err) => {
      setPresetFeedback(`Erro ao iniciar AudioWorklet: ${err.message}`, true);
    });
  }
  physics.toggleIgnition();
  updateEngineStateUi(physics.engineState);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(physics.getState(), false);
  }
}

async function triggerOneShotEvent(triggerFn) {
  await ensureAudioRunning().catch(() => {});
  triggerFn();
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(physics.getState(), false);
  }
}

function setHornPressed(active) {
  physics.setHornActive(active);
  els.btnHorn.classList.toggle('is-active', active);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(physics.getState(), false);
  } else if (active) {
    ensureAudioRunning()
      .then((ok) => {
        if (ok && audioContext && audioContext.state === 'running') {
          sendPhysicsToWorklet(physics.getState(), false);
        }
      })
      .catch(() => {});
  }
}

function updateEngineStateUi(engineState) {
  const label = STATE_LABELS[engineState] || engineState;
  els.engineStatePill.textContent = `Estado: ${label}`;
  els.engineStatePill.classList.toggle('is-running', engineState === ENGINE_STATE.RUNNING);
  els.engineStatePill.classList.toggle(
    'is-transitional',
    engineState === ENGINE_STATE.STARTING ||
      engineState === ENGINE_STATE.STOPPING ||
      engineState === ENGINE_STATE.PARKING_BRAKE
  );

  const isRunningOrStarting =
    engineState === ENGINE_STATE.RUNNING || engineState === ENGINE_STATE.STARTING;
  els.btnToggleEngine.classList.toggle('is-on', isRunningOrStarting);
  els.btnToggleEngine.innerHTML = isRunningOrStarting
    ? 'Desligar Motor <kbd>E</kbd>'
    : 'Dar Partida <kbd>E</kbd>';
}

function updateTelemetryUi(state, now) {
  updateEngineStateUi(state.engineState);

  els.telCurrentRpm.textContent = `${Math.round(state.currentRpm)}`;
  els.telTargetRpm.textContent = `${Math.round(state.targetRpm)}`;
  els.telPitch.textContent = `${state.playbackRate.toFixed(2)}×`;
  els.telDisplayRpm.textContent = `${Math.round(state.displayRpm)}`;
  els.telLoad.textContent = `${Math.round(state.engineLoad)}`;

  const prePct = Math.round(latestPrePeakAbs * 100);
  const postPct = Math.round(latestPostPeakAbs * 100);
  els.telPeak.textContent = `${prePct}% → ${postPct}%`;
  els.telClipCount.textContent = `${latestClipCount}`;

  const idlePct = Math.round(state.idleMixWeight * 100);
  const revPct = Math.round(state.revMixWeight * 100);
  els.telCrossfadeText.textContent = `Idle ${idlePct}% | Rev ${revPct}%`;
  els.crossfadeIdleBar.style.width = `${idlePct}%`;
  els.crossfadeRevBar.style.width = `${revPct}%`;

  const audioRunning = Boolean(audioContext && audioContext.state === 'running');
  for (const pill of els.soundPills) {
    const key = pill.dataset.sound;
    pill.classList.toggle('is-active', audioRunning && Boolean(latestActiveSounds[key]));
  }

  const isOverUnity = now < clipLatchUntil;
  const isHardClip = isOverUnity && state.clipMode === 'hard';
  const isSoftLimiting = isOverUnity && state.clipMode === 'soft';

  els.clipIndicator.classList.toggle('is-clipping', isHardClip);
  els.clipIndicator.classList.toggle('is-soft-limiting', isSoftLimiting);
  els.clipIndicatorLabel.textContent = isSoftLimiting ? 'SOFT LIMIT' : 'CLIPPING';

  return { isOverUnity, isHardClip, isSoftLimiting };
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

function drawTransferPanel(ctx, x0, y0, width, height, clipMode, prePeakAbs, postPeakAbs) {
  const pad = 10;
  const plotX = x0 + pad;
  const plotY = y0 + 22;
  const plotW = Math.max(40, width - pad * 2);
  const plotH = Math.max(40, height - 34);
  const maxIn = 2.5;
  const maxOut = 1.25;

  const toCanvasX = (inVal) => plotX + ((inVal + maxIn) / (2 * maxIn)) * plotW;
  const toCanvasY = (outVal) => plotY + plotH / 2 - (outVal / maxOut) * (plotH / 2);

  // Eixos
  ctx.strokeStyle = 'rgba(77, 124, 15, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plotX, toCanvasY(0));
  ctx.lineTo(plotX + plotW, toCanvasY(0));
  ctx.moveTo(toCanvasX(0), plotY);
  ctx.lineTo(toCanvasX(0), plotY + plotH);
  ctx.stroke();

  // Guias ±1.0 saída
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(77, 124, 15, 0.4)';
  for (const bound of [1, -1]) {
    const y = toCanvasY(bound);
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(plotX + plotW, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const plotCurve = (fn, color, lineWidth, dashed) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    const steps = 64;
    for (let i = 0; i <= steps; i++) {
      const inVal = -maxIn + (i / steps) * (2 * maxIn);
      const px = toCanvasX(inVal);
      const py = toCanvasY(fn(inVal));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  };

  plotCurve(
    hardClipSample,
    clipMode === 'hard' ? '#22d3ee' : 'rgba(34, 211, 238, 0.3)',
    clipMode === 'hard' ? 2 : 1,
    clipMode !== 'hard'
  );
  plotCurve(
    softClipSample,
    clipMode === 'soft' ? '#a855f7' : 'rgba(168, 85, 247, 0.35)',
    clipMode === 'soft' ? 2 : 1,
    clipMode !== 'soft'
  );

  // Ponto de operação ao vivo (pico positivo pré -> saída)
  if (prePeakAbs > 0.005) {
    const clampedIn = Math.min(prePeakAbs, maxIn);
    const activeFn = clipMode === 'soft' ? softClipSample : hardClipSample;
    const dotX = toCanvasX(clampedIn);
    const dotY = toCanvasY(activeFn(clampedIn));
    ctx.fillStyle = prePeakAbs > 1.0 && clipMode === 'hard' ? '#ff2a6d' : '#84ff33';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.font = '10px Cascadia Code, Consolas, monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText('Curva In × Out', plotX, y0 + 13);
  ctx.fillStyle = '#22d3ee';
  ctx.fillText('HARD', plotX, y0 + height - 6);
  ctx.fillStyle = '#a855f7';
  ctx.fillText('SOFT', plotX + 36, y0 + height - 6);
  ctx.fillStyle = '#84ff33';
  ctx.fillText(`${Math.round(postPeakAbs * 100)}%`, plotX + plotW - 32, y0 + height - 6);
}

function drawOscilloscope(waveform, clipFlags, clipMode, prePeakAbs, postPeakAbs) {
  const canvas = els.scopeCanvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || 720;
  const cssHeight = canvas.clientHeight || 240;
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

  const showTransfer = cssWidth >= 460;
  const waveWidth = showTransfer ? Math.floor(cssWidth * 0.78) - 6 : cssWidth;

  const padY = 14;
  const halfSpan = (cssHeight - padY * 2) / 2;
  const midY = cssHeight / 2;

  ctx.strokeStyle = 'rgba(77, 124, 15, 0.25)';
  ctx.lineWidth = 1;
  const vDivs = 8;
  for (let i = 1; i < vDivs; i++) {
    const x = (waveWidth / vDivs) * i;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssHeight);
    ctx.stroke();
  }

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
    ctx.lineTo(waveWidth, lvl.y);
    ctx.stroke();
    ctx.fillStyle = '#84cc16';
    ctx.fillText(lvl.label, 8, lvl.val === -1 ? lvl.y - 4 : lvl.y + 12);
  }
  ctx.setLineDash([]);

  const startIdx = findRisingZeroCrossing(waveform);
  const count = Math.min(SCOPE_DISPLAY_SAMPLES, waveform.length - startIdx);

  if (count > 1) {
    let traceColor = '#84ff33';
    if (clipFlags.isHardClip) {
      traceColor = '#ff2a6d';
    } else if (clipFlags.isSoftLimiting) {
      traceColor = '#a855f7';
    }
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const sample = clamp(waveform[startIdx + i], -1, 1);
      const x = (i / (count - 1)) * waveWidth;
      const y = midY - sample * halfSpan;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  if (showTransfer) {
    const divX = waveWidth + 4;
    ctx.strokeStyle = 'rgba(44, 36, 74, 0.9)';
    ctx.beginPath();
    ctx.moveTo(divX, 6);
    ctx.lineTo(divX, cssHeight - 6);
    ctx.stroke();

    drawTransferPanel(
      ctx,
      divX + 4,
      0,
      cssWidth - (divX + 6),
      cssHeight,
      clipMode,
      prePeakAbs,
      postPeakAbs
    );
  }

  ctx.restore();
}

function handleKeyboardShortcuts() {
  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const isRangeInput =
      event.target instanceof HTMLInputElement && event.target.type === 'range';
    const isSelectInput = event.target instanceof HTMLSelectElement;

    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && isRangeInput) {
      return;
    }

    if (event.code === 'Space' && !isSelectInput) {
      event.preventDefault();
      if (!event.repeat) {
        setHornPressed(true);
      }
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
      handleIgnitionToggle();
    } else if (key === 'f' && !event.repeat) {
      triggerOneShotEvent(() => physics.triggerAirBrake());
    } else if (key === 'g' && !event.repeat) {
      triggerOneShotEvent(() => physics.triggerWastegate());
    } else if (key === 'p' && !event.repeat) {
      triggerOneShotEvent(() => physics.triggerParkingBrake());
    }
  });

  window.addEventListener('keyup', (event) => {
    const key = event.key.toLowerCase();
    if (event.code === 'Space') {
      setHornPressed(false);
    } else if (key === 'w' || event.key === 'ArrowUp') {
      heldKeys.delete('up');
    } else if (key === 's' || event.key === 'ArrowDown') {
      heldKeys.delete('down');
    }
  });

  window.addEventListener('blur', () => {
    heldKeys.clear();
    setHornPressed(false);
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
    latestPrePeakAbs = 0;
    latestPostPeakAbs = 0;
    latestClipCount = 0;
    latestActiveSounds = {};
  }

  const clipFlags = updateTelemetryUi(state, now);
  drawOscilloscope(
    latestWaveform,
    clipFlags,
    state.clipMode,
    latestPrePeakAbs,
    latestPostPeakAbs
  );

  requestAnimationFrame(tick);
}

function installGlobalErrorHandlers() {
  window.addEventListener('error', (event) => {
    const msg = event?.message || String(event?.error || 'Erro desconhecido');
    setPresetFeedback(`Erro na interface: ${msg}`, true);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const msg = event?.reason?.message || String(event?.reason || 'Promise rejeitada');
    setPresetFeedback(`Erro assíncrono: ${msg}`, true);
  });
}

function init() {
  installGlobalErrorHandlers();
  if (window.location.protocol === 'file:') {
    els.fileWarning.classList.remove('hidden');
  }

  for (const ch of CHANNEL_NAMES) {
    renderChannelMetadata(ch, buffers[ch]);
    setupChannelDropzone(
      ch,
      document.getElementById(`dropzone-${ch}`),
      document.getElementById(`file-${ch}`)
    );
  }
  syncDurationsToPhysics();
  syncConfigUiFromPhysics();
  updateAudioStatusUi();

  els.btnToggleAudio.addEventListener('click', (e) => {
    e.currentTarget.blur();
    toggleAudio();
  });
  els.btnToggleEngine.addEventListener('click', (e) => {
    e.currentTarget.blur();
    handleIgnitionToggle();
  });
  els.btnScopeHold.addEventListener('click', (e) => {
    e.currentTarget.blur();
    scopeHold = !scopeHold;
    els.btnScopeHold.classList.toggle('is-active', scopeHold);
    els.btnScopeHold.textContent = scopeHold ? 'Retomar (Live)' : 'Congelar (Hold)';
  });

  for (const btn of els.presetButtons) {
    btn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      loadPreset(btn.dataset.preset);
    });
  }

  els.btnHorn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    setHornPressed(true);
  });
  for (const evt of ['pointerup', 'pointerleave', 'pointercancel']) {
    els.btnHorn.addEventListener(evt, () => {
      setHornPressed(false);
    });
  }
  els.btnAirBrake.addEventListener('click', (e) => {
    e.currentTarget.blur();
    triggerOneShotEvent(() => physics.triggerAirBrake());
  });
  els.btnWastegate.addEventListener('click', (e) => {
    e.currentTarget.blur();
    triggerOneShotEvent(() => physics.triggerWastegate());
  });
  els.btnParkingBrake.addEventListener('click', (e) => {
    e.currentTarget.blur();
    triggerOneShotEvent(() => physics.triggerParkingBrake());
  });

  els.selectKnockMode.addEventListener('change', () => {
    physics.updateConfig({ knockCylinderMode: els.selectKnockMode.value });
    syncConfigUiFromPhysics();
  });
  els.btnClipHard.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ clipMode: 'hard' });
    syncConfigUiFromPhysics();
  });
  els.btnClipSoft.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ clipMode: 'soft' });
    syncConfigUiFromPhysics();
  });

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
  bindConfigSlider(els.sliderKnockVol, 'dieselKnockVolumePercentage');
  bindConfigSlider(els.sliderKnockInterval, 'dieselKnockInterval');
  bindConfigSlider(els.sliderKnockAdaptive, 'dieselKnockAdaptiveVolumePercentage');
  bindConfigSlider(els.sliderKnockStart, 'dieselKnockStartPoint');
  bindConfigSlider(els.sliderClipDrive, 'clipDrive');

  handleKeyboardShortcuts();
  requestAnimationFrame(tick);
}

init();
