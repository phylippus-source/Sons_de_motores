import { parseSoundHeader, createSyntheticSoundPack } from './h_parser.js?v=3.0';
import {
  EnginePhysics,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_GEAR_RATIOS,
  ENGINE_STATE,
  GEARBOX_MODES,
  clamp
} from './physics.js?v=3.0';
import { hardClipSample, softClipSample } from './dsp_engine.js?v=3.0';

const SOUNDS_BASE = './referencia/Rc_Engine_Sound_ESP32/src/vehicles/sounds/';
const CHANNEL_NAMES = [
  'idle',
  'rev',
  'start',
  'knock',
  'wastegate',
  'airBrake',
  'parkingBrake',
  'shifting',
  'jakeBrake',
  'horn'
];

const PRESET_COMMON_GASOLINE_CONFIG = {
  dieselKnockAdaptiveVolumePercentage: 30,
  wastegateVolumePercentage: 0,
  brakeVolumePercentage: 0,
  parkingBrakeVolumePercentage: 0,
  jakeBrakeVolumePercentage: 0,
  jakeBrakeMinRpm: 180,
  hornVolumePercentage: 110
};

function gasolineFiles(idle, rev, start, knock, shifting = 'ClunkingGearShifting.h') {
  return {
    idle,
    rev,
    start,
    knock,
    wastegate: 'WastegateDummy.h',
    airBrake: 'AirBrakeDummy.h',
    parkingBrake: 'ParkingBrakeDummy.h',
    shifting,
    jakeBrake: 'JakeBrake.h',
    horn: 'CarHorn.h'
  };
}

function gasolineConfig(overrides) {
  return { ...PRESET_COMMON_GASOLINE_CONFIG, ...overrides };
}

const PRESETS = {
  synthetic: {
    label: 'Fallback Sintético',
    files: null,
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 290,
      revSwitchPoint: 50,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 100,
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
      shiftingVolumePercentage: 150,
      jakeBrakeVolumePercentage: 130,
      jakeBrakeMinRpm: 180,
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
      shifting: 'ClunkingGearShifting.h',
      jakeBrake: 'ScaniaV8jakebrake.h',
      horn: 'ScaniaV8trainHorn.h'
    },
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 290,
      revSwitchPoint: 50,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 100,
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
      shiftingVolumePercentage: 150,
      jakeBrakeVolumePercentage: 120,
      jakeBrakeMinRpm: 180,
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
      shifting: 'ClunkingGearShifting.h',
      jakeBrake: 'JakeBrake.h',
      horn: 'CaboverCAThorn.h'
    },
    config: {
      acc: 2,
      dec: 1,
      maxRpmPercentage: 350,
      revSwitchPoint: 50,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 100,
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
      shiftingVolumePercentage: 200,
      jakeBrakeVolumePercentage: 130,
      jakeBrakeMinRpm: 180,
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
      shifting: 'ClunkingGearShifting.h',
      jakeBrake: '1981KenworthW900A_DetroitJakeBrake.h',
      horn: 'CaboverCAThorn.h'
    },
    config: {
      acc: 3,
      dec: 1,
      maxRpmPercentage: 350,
      revSwitchPoint: 50,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 100,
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
      shiftingVolumePercentage: 200,
      jakeBrakeVolumePercentage: 200,
      jakeBrakeMinRpm: 180,
      hornVolumePercentage: 200
    }
  },
  'chevy-ls3': {
    label: 'Chevy LS3 6.2 V8 (NASCAR)',
    files: gasolineFiles('62LS3Idle.h', '62LS3Rev2.h', '62LS3Start2.h', '62LS3Knock.h'),
    config: gasolineConfig({
      acc: 4,
      dec: 2,
      maxRpmPercentage: 340,
      revSwitchPoint: 100,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 95,
      idleVolumePercentage: 110,
      revVolumePercentage: 150,
      startVolumePercentage: 130,
      dieselKnockVolumePercentage: 750,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 400,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 90
    })
  },
  'mustang-65': {
    label: 'Mustang 1965 V8',
    files: gasolineFiles(
      '1965FordMustangV8idleLowpass.h',
      '1965FordMustangV8revLowpass.h',
      '1965FordMustangV8startShort.h',
      '1965FordMustangV8knockLowpass.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 2,
      maxRpmPercentage: 280,
      revSwitchPoint: 10,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 80,
      revVolumePercentage: 80,
      startVolumePercentage: 90,
      dieselKnockVolumePercentage: 600,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 50,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 80
    })
  },
  'chevy-nova': {
    label: 'Chevy Nova V8',
    files: gasolineFiles(
      'ChevyNovaCoupeV8idle.h',
      'ChevyNovaCoupeV8rev.h',
      'DefenderV8Start.h',
      'ChevyNovaCoupeV8knock.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 2,
      maxRpmPercentage: 350,
      revSwitchPoint: 10,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 100,
      revVolumePercentage: 100,
      startVolumePercentage: 90,
      dieselKnockVolumePercentage: 150,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 50,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 80
    })
  },
  'chevy-468': {
    label: 'Chevy 468 Big Block V8',
    files: gasolineFiles(
      'ChevyPickupV8SoundIdle.h',
      'ChevyPickupV8SoundRev.h',
      'ChevyPickupV8SoundStart.h',
      'ChevyPickupV8SoundKnock.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 1,
      maxRpmPercentage: 330,
      revSwitchPoint: 10,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 90,
      revVolumePercentage: 100,
      startVolumePercentage: 100,
      dieselKnockVolumePercentage: 600,
      dieselKnockInterval: 16,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8_468',
      shiftingVolumePercentage: 80
    })
  },
  'hemi-392': {
    label: 'Rubicon HEMI 392 V8',
    files: gasolineFiles(
      'JeepWranglerRubicon392V8Idle.h',
      'JeepWranglerRubicon392V8Rev.h',
      'JeepWranglerRubicon392V8Start.h',
      'JeepWranglerRubicon392V8Knock.h',
      'AirShiftingDummy.h'
    ),
    config: gasolineConfig({
      acc: 4,
      dec: 2,
      maxRpmPercentage: 400,
      revSwitchPoint: 10,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 100,
      revVolumePercentage: 120,
      startVolumePercentage: 110,
      dieselKnockVolumePercentage: 800,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 400,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 0
    })
  },
  'trackhawk-v8': {
    label: 'Trackhawk V8',
    files: gasolineFiles(
      'JeepGrandCherokeeTrackhawkIdle.h',
      'ScaniaV8rev.h',
      'carCranking.h',
      'TrackhawkKnock.h',
      'AirShiftingDummy.h'
    ),
    config: gasolineConfig({
      acc: 4,
      dec: 2,
      maxRpmPercentage: 300,
      revSwitchPoint: 250,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 95,
      idleVolumePercentage: 100,
      revVolumePercentage: 100,
      startVolumePercentage: 110,
      dieselKnockVolumePercentage: 800,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 0
    })
  },
  'laferrari-v12': {
    label: 'LaFerrari V12',
    files: gasolineFiles(
      'LaFerrariIdle.h',
      'LaFerrariRev.h',
      'LaFerrariStart.h',
      'LaFerrariKnock.h',
      'AirShiftingDummy.h'
    ),
    config: gasolineConfig({
      acc: 5,
      dec: 3,
      maxRpmPercentage: 400,
      revSwitchPoint: 50,
      idleEndPoint: 300,
      idleVolumeProportionPercentage: 100,
      idleVolumePercentage: 100,
      revVolumePercentage: 120,
      startVolumePercentage: 110,
      dieselKnockVolumePercentage: 600,
      dieselKnockInterval: 12,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 0
    })
  },
  'jaguar-xjs': {
    label: 'Jaguar XJS V12',
    files: gasolineFiles(
      'JaguarXJSidle2.h',
      'JaguarXJSrev2.h',
      'JaguarXJSstart.h',
      'DieselKnockDummy.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 2,
      maxRpmPercentage: 300,
      revSwitchPoint: 100,
      idleEndPoint: 300,
      idleVolumeProportionPercentage: 100,
      idleVolumePercentage: 100,
      revVolumePercentage: 110,
      startVolumePercentage: 100,
      dieselKnockVolumePercentage: 0,
      dieselKnockInterval: 12,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'FLAT',
      shiftingVolumePercentage: 70
    })
  },
  'mgb-v8': {
    label: 'MGB GT V8',
    files: gasolineFiles(
      'MGBGtV8idle.h',
      'MGBGtV8rev.h',
      'MGBGtV8start.h',
      'MGBGtV8knock.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 2,
      maxRpmPercentage: 350,
      revSwitchPoint: 250,
      idleEndPoint: 500,
      idleVolumeProportionPercentage: 80,
      idleVolumePercentage: 100,
      revVolumePercentage: 110,
      startVolumePercentage: 100,
      dieselKnockVolumePercentage: 700,
      dieselKnockInterval: 8,
      dieselKnockStartPoint: 10,
      knockCylinderMode: 'V8',
      shiftingVolumePercentage: 80
    })
  },
  'vw-beetle': {
    label: 'VW Fusca Boxer 4T',
    files: gasolineFiles(
      'VWBeetleIdle.h',
      'VWBeetleRev2.h',
      'VWBeetleStart.h',
      'VWBeetleKnock.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 2,
      maxRpmPercentage: 320,
      revSwitchPoint: 280,
      idleEndPoint: 300,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 85,
      revVolumePercentage: 90,
      startVolumePercentage: 85,
      dieselKnockVolumePercentage: 100,
      dieselKnockInterval: 4,
      dieselKnockStartPoint: 50,
      knockCylinderMode: 'FLAT',
      shiftingVolumePercentage: 80
    })
  },
  'fj40-6l': {
    label: 'Land Cruiser FJ40 6L',
    files: gasolineFiles(
      'FJ40idle.h',
      'FJ40rev2.h',
      'DefenderV8Start.h',
      'FJ40knock.h'
    ),
    config: gasolineConfig({
      acc: 3,
      dec: 1,
      maxRpmPercentage: 350,
      revSwitchPoint: 200,
      idleEndPoint: 400,
      idleVolumeProportionPercentage: 90,
      idleVolumePercentage: 100,
      revVolumePercentage: 100,
      startVolumePercentage: 90,
      dieselKnockVolumePercentage: 120,
      dieselKnockInterval: 6,
      dieselKnockStartPoint: 250,
      knockCylinderMode: 'R6',
      shiftingVolumePercentage: 80
    })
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
const WORKLET_VERSION = '3.0';

const physics = new EnginePhysics(
  {
    ...DEFAULT_ENGINE_CONFIG,
    gearboxMode: GEARBOX_MODES.AUTO,
    gearRatios: [...DEFAULT_GEAR_RATIOS],
    jakeBrakeAuto: true,
    lpfEnabled: true,
    bitDepth: 16
  },
  { initialState: ENGINE_STATE.OFF }
);

let buffers = createSyntheticSoundPack();

const heldKeys = new Set();

let audioContext = null;
let workletNode = null;
let audioInitialized = false;
let audioInitPromise = null;

let latestWaveform = new Float32Array(512);
let latestPrePeakAbs = 0;
let latestPostPeakAbs = 0;
let latestQuantErrorRms = 0;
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

  btnGearAuto: document.getElementById('btn-gear-auto'),
  btnGearManual: document.getElementById('btn-gear-manual'),
  btnGearNeutral: document.getElementById('btn-gear-neutral'),
  gearDisplay: document.getElementById('gear-display'),
  valSpeedKmh: document.getElementById('val-speed-kmh'),
  shiftBadge: document.getElementById('shift-badge'),
  btnGearDown: document.getElementById('btn-gear-down'),
  btnGearUp: document.getElementById('btn-gear-up'),
  gearButtons: Array.from(document.querySelectorAll('[data-gear]')),
  ratioSliders: [1, 2, 3, 4, 5, 6].map((g) => document.getElementById(`ratio-gear-${g}`)),
  ratioValues: [1, 2, 3, 4, 5, 6].map((g) => document.getElementById(`val-ratio-${g}`)),
  btnResetRatios: document.getElementById('btn-reset-ratios'),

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
  btnJakeBrake: document.getElementById('btn-jake-brake'),
  btnJakeAuto: document.getElementById('btn-jake-auto'),
  sliderJakeVol: document.getElementById('slider-jake-vol'),
  valJakeVol: document.getElementById('val-jake-vol'),
  sliderShiftingVol: document.getElementById('slider-shifting-vol'),
  valShiftingVol: document.getElementById('val-shifting-vol'),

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
  btnLpfToggle: document.getElementById('btn-lpf-toggle'),
  sliderLpfMin: document.getElementById('slider-lpf-min'),
  valLpfMin: document.getElementById('val-lpf-min'),
  sliderLpfMax: document.getElementById('slider-lpf-max'),
  valLpfMax: document.getElementById('val-lpf-max'),
  btnBits16: document.getElementById('btn-bits-16'),
  btnBits8: document.getElementById('btn-bits-8'),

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
  telGearSpeed: document.getElementById('tel-gear-speed'),
  telLpfCutoff: document.getElementById('tel-lpf-cutoff'),
  telBitDepth: document.getElementById('tel-bit-depth'),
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
    setPresetFeedback('Pacote completo de fallback sintético carregado (10 canais).');
    return;
  }

  setPresetFeedback(`Carregando preset ${preset.label} (10 canais)...`);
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
    setPresetFeedback(`Preset ${preset.label} carregado com 10 canais reais (.h).`);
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
  if (Number.isFinite(msg.quantErrorRms)) {
    latestQuantErrorRms = msg.quantErrorRms;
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

function formatGearLabel(gear) {
  if (gear === 0) return 'N';
  if (gear === 6) return '6ª OD';
  return `${gear}ª`;
}

function updateGearboxUi(state) {
  const mode = state.gearboxMode;
  els.btnGearAuto.classList.toggle('is-active', mode === GEARBOX_MODES.AUTO);
  els.btnGearManual.classList.toggle('is-active', mode === GEARBOX_MODES.MANUAL);
  els.btnGearNeutral.classList.toggle(
    'is-active',
    mode === GEARBOX_MODES.DIRECT || state.currentGear === 0
  );

  els.gearDisplay.textContent = formatGearLabel(state.currentGear);
  els.valSpeedKmh.textContent = `${Math.round(state.displaySpeedKmh)} km/h`;

  let badgeText = 'ENGATADA';
  if (state.currentGear === 0 || mode === GEARBOX_MODES.DIRECT) {
    badgeText = 'PONTO MORTO';
  } else if (state.overRevActive) {
    badgeText = 'GIRO ALTO!';
  } else if (state.shiftInProgress) {
    badgeText = state.shiftDirection < 0 ? 'REDUZINDO!' : 'TROCANDO...';
  } else if (state.jakeBrakeActive) {
    badgeText = 'FREIO MOTOR';
  } else if (!state.clutchEngaged) {
    badgeText = 'EMBREAGEM';
  }

  els.shiftBadge.textContent = badgeText;
  els.shiftBadge.classList.toggle('is-overrev', Boolean(state.overRevActive));
  els.shiftBadge.classList.toggle(
    'is-shifting',
    !state.overRevActive && Boolean(state.shiftInProgress || state.jakeBrakeActive)
  );

  for (const btn of els.gearButtons) {
    const btnGear = Number(btn.dataset.gear);
    btn.classList.toggle('is-active', state.currentGear === btnGear);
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

  els.sliderJakeVol.value = String(cfg.jakeBrakeVolumePercentage);
  els.valJakeVol.textContent = `${Math.round(cfg.jakeBrakeVolumePercentage)}%`;
  els.sliderShiftingVol.value = String(cfg.shiftingVolumePercentage);
  els.valShiftingVol.textContent = `${Math.round(cfg.shiftingVolumePercentage)}%`;
  els.btnJakeAuto.classList.toggle('is-active', Boolean(cfg.jakeBrakeAuto));
  els.btnJakeAuto.textContent = cfg.jakeBrakeAuto ? 'Jake Auto: ON' : 'Jake Auto: OFF';

  for (let i = 0; i < 6; i++) {
    const ratio = cfg.gearRatios[i + 1];
    if (els.ratioSliders[i]) {
      els.ratioSliders[i].value = ratio.toFixed(2);
    }
    if (els.ratioValues[i]) {
      els.ratioValues[i].textContent = `${ratio.toFixed(2)}×`;
    }
  }

  els.btnLpfToggle.classList.toggle('is-active', Boolean(cfg.lpfEnabled));
  els.btnLpfToggle.textContent = cfg.lpfEnabled ? 'LPF Dinâmico: ON' : 'LPF Dinâmico: BYPASS';
  els.sliderLpfMin.value = String(cfg.lpfMinCutoffHz);
  els.valLpfMin.textContent = `${Math.round(cfg.lpfMinCutoffHz)} Hz`;
  els.sliderLpfMax.value = String(cfg.lpfMaxCutoffHz);
  els.valLpfMax.textContent = `${Math.round(cfg.lpfMaxCutoffHz)} Hz`;

  els.btnBits16.classList.toggle('is-active', cfg.bitDepth === 16);
  els.btnBits8.classList.toggle('is-active', cfg.bitDepth === 8);

  els.btnClipHard.classList.toggle('is-active', cfg.clipMode === 'hard');
  els.btnClipSoft.classList.toggle('is-active', cfg.clipMode === 'soft');
  els.sliderClipDrive.value = String(cfg.clipDrive);
  els.valClipDrive.textContent = `${cfg.clipDrive.toFixed(2)}×`;

  updateGearboxUi(physics.getState());
}

function bindConfigSlider(sliderEl, configKey) {
  sliderEl.addEventListener('input', () => {
    physics.updateConfig({ [configKey]: Number(sliderEl.value) });
    syncConfigUiFromPhysics();
  });
}

function pushCurrentPhysicsImmediate() {
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(physics.getState(), false);
  }
}

function selectGearboxMode(mode) {
  physics.setGearboxMode(mode);
  const state = physics.getState();
  updateGearboxUi(state);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(state, false);
  }
}

function selectManualGear(gear) {
  if (gear === 0) {
    selectGearboxMode(GEARBOX_MODES.DIRECT);
    return;
  }
  if (physics.config.gearboxMode !== GEARBOX_MODES.MANUAL) {
    physics.setGearboxMode(GEARBOX_MODES.MANUAL);
  }
  physics.setGear(gear);
  const state = physics.getState();
  updateGearboxUi(state);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(state, false);
  }
}

function stepManualGear(delta) {
  if (physics.config.gearboxMode !== GEARBOX_MODES.MANUAL) {
    physics.setGearboxMode(GEARBOX_MODES.MANUAL);
  }
  if (delta > 0) {
    physics.shiftUp();
  } else {
    physics.shiftDown();
  }
  const state = physics.getState();
  updateGearboxUi(state);
  if (audioContext && audioContext.state === 'running') {
    sendPhysicsToWorklet(state, false);
  }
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
  pushCurrentPhysicsImmediate();
}

async function triggerOneShotEvent(triggerFn) {
  await ensureAudioRunning().catch(() => {});
  triggerFn();
  pushCurrentPhysicsImmediate();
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

function setJakeBrakePressed(active) {
  physics.setJakeBrakeManual(active);
  els.btnJakeBrake.classList.toggle('is-active', active);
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
  updateGearboxUi(state);

  els.telCurrentRpm.textContent = `${Math.round(state.currentRpm)}`;
  els.telTargetRpm.textContent = `${Math.round(state.targetRpm)}`;
  els.telPitch.textContent = `${state.playbackRate.toFixed(2)}×`;
  els.telDisplayRpm.textContent = `${Math.round(state.displayRpm)}`;
  els.telLoad.textContent = `${Math.round(state.engineLoad)}`;
  els.telGearSpeed.textContent = `${formatGearLabel(state.currentGear)} · ${Math.round(state.displaySpeedKmh)} km/h`;
  els.telLpfCutoff.textContent = state.lpfEnabled ? `${Math.round(state.lpfCutoffHz)} Hz` : 'BYPASS';
  els.telBitDepth.textContent = state.bitDepth === 8 ? '8-bit DAC' : '16-bit I2S';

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

  const state = clipFlags.state;
  if (state) {
    const lpfTag = state.lpfEnabled ? `LPF ${Math.round(state.lpfCutoffHz)} Hz` : 'LPF BYPASS';
    const dacTag =
      state.bitDepth === 8
        ? `8-bit DAC · ΔRMS ${latestQuantErrorRms.toFixed(4)}`
        : '16-bit I2S';
    const hudText = `${lpfTag}  |  ${dacTag}`;
    ctx.font = '10px Cascadia Code, Consolas, monospace';
    ctx.fillStyle = state.bitDepth === 8 ? '#e9d5ff' : '#22d3ee';
    ctx.fillText(hudText, Math.max(54, waveWidth - ctx.measureText(hudText).width - 8), 16);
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
    } else if (key === 'a' && !event.repeat && !isSelectInput) {
      stepManualGear(-1);
    } else if (key === 'd' && !event.repeat && !isSelectInput) {
      stepManualGear(1);
    } else if (key === 'n' && !event.repeat && !isSelectInput) {
      selectManualGear(0);
    } else if (key >= '1' && key <= '6' && !event.repeat && !isSelectInput) {
      selectManualGear(Number(key));
    } else if (key === 'j' && !event.repeat && !isSelectInput) {
      setJakeBrakePressed(true);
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
    } else if (key === 'j') {
      setJakeBrakePressed(false);
    }
  });

  window.addEventListener('blur', () => {
    heldKeys.clear();
    setHornPressed(false);
    setJakeBrakePressed(false);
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
    latestQuantErrorRms = 0;
    latestClipCount = 0;
    latestActiveSounds = {};
  }

  const clipFlags = updateTelemetryUi(state, now);
  clipFlags.state = state;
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

  els.btnGearAuto.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectGearboxMode(GEARBOX_MODES.AUTO);
  });
  els.btnGearManual.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectGearboxMode(GEARBOX_MODES.MANUAL);
  });
  els.btnGearNeutral.addEventListener('click', (e) => {
    e.currentTarget.blur();
    selectManualGear(0);
  });
  els.btnGearDown.addEventListener('click', (e) => {
    e.currentTarget.blur();
    stepManualGear(-1);
  });
  els.btnGearUp.addEventListener('click', (e) => {
    e.currentTarget.blur();
    stepManualGear(1);
  });
  for (const btn of els.gearButtons) {
    btn.addEventListener('click', (e) => {
      e.currentTarget.blur();
      selectManualGear(Number(btn.dataset.gear));
    });
  }
  els.ratioSliders.forEach((slider, idx) => {
    if (!slider) return;
    slider.addEventListener('input', () => {
      physics.setGearRatio(idx + 1, Number(slider.value));
      syncConfigUiFromPhysics();
      pushCurrentPhysicsImmediate();
    });
  });
  els.btnResetRatios.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.resetGearRatios();
    syncConfigUiFromPhysics();
    pushCurrentPhysicsImmediate();
  });

  els.btnHorn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    setHornPressed(true);
  });
  for (const evt of ['pointerup', 'pointerleave', 'pointercancel']) {
    els.btnHorn.addEventListener(evt, () => {
      setHornPressed(false);
    });
  }
  els.btnJakeBrake.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    setJakeBrakePressed(true);
  });
  for (const evt of ['pointerup', 'pointerleave', 'pointercancel']) {
    els.btnJakeBrake.addEventListener(evt, () => {
      setJakeBrakePressed(false);
    });
  }
  els.btnJakeAuto.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ jakeBrakeAuto: !physics.config.jakeBrakeAuto });
    syncConfigUiFromPhysics();
    pushCurrentPhysicsImmediate();
  });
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

  els.btnLpfToggle.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ lpfEnabled: !physics.config.lpfEnabled });
    syncConfigUiFromPhysics();
    pushCurrentPhysicsImmediate();
  });
  els.btnBits16.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ bitDepth: 16 });
    syncConfigUiFromPhysics();
    pushCurrentPhysicsImmediate();
  });
  els.btnBits8.addEventListener('click', (e) => {
    e.currentTarget.blur();
    physics.updateConfig({ bitDepth: 8 });
    syncConfigUiFromPhysics();
    pushCurrentPhysicsImmediate();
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
  bindConfigSlider(els.sliderJakeVol, 'jakeBrakeVolumePercentage');
  bindConfigSlider(els.sliderShiftingVol, 'shiftingVolumePercentage');
  bindConfigSlider(els.sliderLpfMin, 'lpfMinCutoffHz');
  bindConfigSlider(els.sliderLpfMax, 'lpfMaxCutoffHz');
  bindConfigSlider(els.sliderClipDrive, 'clipDrive');

  handleKeyboardShortcuts();
  requestAnimationFrame(tick);
}

init();
