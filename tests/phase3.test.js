import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSoundHeader, createSyntheticSoundPack } from '../src/h_parser.js';
import {
  ENGINE_STATE,
  GEARBOX_MODES,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_GEAR_RATIOS,
  EnginePhysics,
  computePlaybackRate
} from '../src/physics.js';
import { DieselDspEngine, computeLpfAlpha, quantizeSample } from '../src/dsp_engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOUNDS_DIR = path.join(
  PROJECT_ROOT,
  'referencia',
  'Rc_Engine_Sound_ESP32',
  'src',
  'vehicles',
  'sounds'
);

test('h_parser (Fase 3): lê headers reais de shifting e jakeBrake + createSyntheticSoundPack com 10 canais', async () => {
  const realPhase3Files = [
    'ClunkingGearShifting.h',
    'AirShifting.h',
    'ScaniaV8jakebrake.h',
    'JakeBrake.h',
    '1981KenworthW900A_DetroitJakeBrake.h'
  ];

  for (const fname of realPhase3Files) {
    const text = await fs.readFile(path.join(SOUNDS_DIR, fname), 'utf8');
    const parsed = parseSoundHeader(text, fname);
    assert.equal(parsed.sampleRate, 22050, fname);
    assert.ok(parsed.sampleCount > 1000, fname);
    assert.ok(parsed.samples instanceof Int8Array, fname);
  }

  const pack = createSyntheticSoundPack(22050);
  const all10Channels = [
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
  for (const ch of all10Channels) {
    const wave = pack[ch];
    assert.ok(wave, `Canal ausente: ${ch}`);
    assert.ok(wave.samples instanceof Int8Array);
    assert.equal(wave.isSynthetic, true);

    let sum = 0;
    for (let i = 0; i < wave.samples.length; i++) {
      sum += wave.samples[i];
    }
    const dcMean = Math.abs(sum / wave.samples.length);
    assert.ok(dcMean < 1.2, `DC médio alto em ${ch}: ${dcMean}`);
  }
});

test('physics (Fase 3): câmbio automático 6 marchas (1ª -> 6ª OD) com queda de RPM e Jake Brake automático', () => {
  const phys = new EnginePhysics(
    {
      ...DEFAULT_ENGINE_CONFIG,
      gearboxMode: GEARBOX_MODES.AUTO,
      jakeBrakeAuto: true
    },
    { initialState: ENGINE_STATE.RUNNING }
  );

  assert.equal(phys.currentGear, 1);
  phys.setThrottlePercent(100);

  const visitedGears = [phys.currentGear];
  const shiftDrops = [];
  let prevGear = phys.currentGear;
  let prevRpm = phys.currentRpm;

  const dt = 1 / 60;
  for (let i = 0; i < 660; i++) {
    const st = phys.step(dt);
    if (st.currentGear !== prevGear) {
      const rpmAtShift = prevRpm;
      // Avança 0.36 s durante/após a troca para medir a queda real de RPM na nova marcha
      let settledState = st;
      for (let j = 0; j < 22; j++) {
        settledState = phys.step(dt);
      }
      shiftDrops.push({ from: prevGear, to: st.currentGear, before: rpmAtShift, after: settledState.currentRpm });
      visitedGears.push(st.currentGear);
      prevGear = settledState.currentGear;
      prevRpm = settledState.currentRpm;
    } else {
      prevRpm = st.currentRpm;
    }
  }

  assert.deepEqual(visitedGears, [1, 2, 3, 4, 5, 6]);
  assert.equal(phys.shiftingSeq, 5);
  for (const drop of shiftDrops) {
    assert.ok(
      drop.after < drop.before,
      `Troca ${drop.from}ª->${drop.to}ª não reduziu RPM: antes=${drop.before}, depois=${drop.after}`
    );
  }
  assert.ok(phys.getState().displaySpeedKmh > 95, 'Não atingiu velocidade de overdrive na 6ª marcha');

  // Soltar acelerador em velocidade alta aciona Jake Brake automático e começa a reduzir marchas
  phys.setThrottlePercent(0);
  let sawJakeAuto = false;
  for (let i = 0; i < 240; i++) {
    const st = phys.step(dt);
    if (st.jakeBrakeActive) {
      sawJakeAuto = true;
    }
  }
  assert.equal(sawJakeAuto, true, 'Jake Brake automático não ativou na desaceleração');
  assert.ok(phys.currentGear < 6, `Esperada redução automática sob Jake Brake, ficou em ${phys.currentGear}ª`);
});

test('physics (Fase 3): relações configuráveis, Neutro livre e redução múltipla (6ª -> 3ª) com motor gritando', () => {
  const phys = new EnginePhysics(
    {
      ...DEFAULT_ENGINE_CONFIG,
      gearboxMode: GEARBOX_MODES.MANUAL,
      jakeBrakeAuto: false
    },
    { initialState: ENGINE_STATE.RUNNING }
  );

  // Relações configuráveis pelo usuário sem mutar DEFAULT_GEAR_RATIOS
  phys.setGearRatio(6, 0.7);
  assert.equal(phys.config.gearRatios[6], 0.7);
  assert.equal(DEFAULT_GEAR_RATIOS[6], 0.78);
  phys.resetGearRatios();
  assert.equal(phys.config.gearRatios[6], 0.78);

  // Simula caminhão embalado em 6ª Overdrive (~75 km/h) e redução brusca direta 6ª -> 3ª sem acelerador
  phys.setGear(6);
  phys.virtualSpeed = 420;
  phys.currentRpm = 420 * 0.78;
  phys.setThrottlePercent(0);

  const rpmBeforeDrop = phys.currentRpm;
  const seqBefore = phys.shiftingSeq;
  phys.setGear(3); // salto direto de 3 marchas (6ª -> 3ª)

  assert.equal(phys.currentGear, 3);
  assert.equal(phys.shiftingSeq, seqBefore + 1);
  assert.equal(phys.shiftDirection, -1);

  let peakRpmDuringScream = rpmBeforeDrop;
  let peakRateDuringScream = 0;
  let peakRevGainWithZeroThrottle = 0;
  let sawOverRev = false;

  for (let i = 0; i < 45; i++) {
    const st = phys.step(1 / 60);
    if (st.currentRpm > peakRpmDuringScream) peakRpmDuringScream = st.currentRpm;
    if (st.playbackRate > peakRateDuringScream) peakRateDuringScream = st.playbackRate;
    if (st.revGain > peakRevGainWithZeroThrottle) peakRevGainWithZeroThrottle = st.revGain;
    if (st.overRevActive) sawOverRev = true;
  }

  assert.equal(sawOverRev, true, 'Redução múltipla 6ª->3ª deveria ativar sobre-giro (overRevActive)');
  assert.ok(peakRpmDuringScream > 510, `Giro deveria subir forte na redução: ${peakRpmDuringScream}`);
  assert.ok(
    peakRateDuringScream > computePlaybackRate(500, 290),
    `Pitch DDS deveria ultrapassar teto normal no grito de redução: ${peakRateDuringScream}`
  );
  assert.ok(
    peakRevGainWithZeroThrottle > 0.35,
    `Ganho de Rev durante grito de redução deveria estar forte mesmo com acelerador 0%: ${peakRevGainWithZeroThrottle}`
  );

  // Neutro livre responde diretamente ao pedal de acelerador
  phys.setGear(0);
  phys.setThrottlePercent(100);
  for (let i = 0; i < 35; i++) {
    phys.step(1 / 60);
  }
  assert.ok(phys.currentRpm > 450);
});

test('dsp_engine (Fase 3): Jake Brake em pitch variável (DDS), crossfade suave e silêncio do Knock', () => {
  const sampleRate = 22050;
  const len = 441; // 50 Hz base para ciclo exato de seno
  const jakeWave = new Int8Array(len);
  const idleWave = new Int8Array(len);
  const knockWave = new Int8Array(128).fill(80);
  for (let i = 0; i < len; i++) {
    const phase = (2 * Math.PI * i) / len;
    jakeWave[i] = Math.round(90 * Math.sin(phase));
    idleWave[i] = Math.round(60 * Math.sin(phase * 2));
  }

  function measureFreqAtRate(rate) {
    const dsp = new DieselDspEngine(44100);
    dsp.setChannelBuffer('idle', idleWave, sampleRate);
    dsp.setChannelBuffer('knock', knockWave, sampleRate);
    dsp.setChannelBuffer('jakeBrake', jakeWave, sampleRate);
    dsp.applyPhysicsState(
      {
        engineState: 'RUNNING',
        playbackRate: rate,
        idleGain: 0.6,
        revGain: 0,
        knockGain: 2.0,
        jakeBrakeGain: 1.0,
        jakeBrakeActive: true,
        masterGain: 1.0,
        lpfEnabled: false,
        bitDepth: 16
      },
      true
    );

    const out = new Float32Array(17640);
    const stats = dsp.renderBlock(out);
    let crossings = 0;
    for (let i = 1; i < out.length; i++) {
      if (out[i - 1] < 0 && out[i] >= 0) crossings++;
    }
    return { crossings, activeSounds: stats.activeSounds };
  }

  const low = measureFreqAtRate(1.0);
  const high = measureFreqAtRate(2.4);

  assert.equal(low.activeSounds.jakeBrake, true);
  assert.equal(low.activeSounds.knock, false);
  assert.ok(Math.abs(high.crossings / low.crossings - 2.4) < 0.08, `Razão pitch Jake: ${high.crossings}/${low.crossings}`);
});

test('dsp_engine (Fase 3): filtro passa-baixa dinâmico IIR 2 polos atenua agudos com carga baixa e abre em carga alta', () => {
  const sampleRate = 48000;
  const len = 4800;
  const highTone = new Int8Array(len);
  for (let i = 0; i < len; i++) {
    // Tom agudo de 4000 Hz dentro da faixa útil
    highTone[i] = Math.round(100 * Math.sin((2 * Math.PI * 4000 * i) / sampleRate));
  }

  assert.ok(computeLpfAlpha(900, sampleRate) < computeLpfAlpha(7500, sampleRate));

  function measureRmsWithLpf(lpfEnabled, cutoffHz) {
    const dsp = new DieselDspEngine(sampleRate);
    dsp.setChannelBuffer('idle', highTone, sampleRate);
    dsp.applyPhysicsState(
      {
        engineState: 'RUNNING',
        playbackRate: 1.0,
        idleGain: 1.0,
        revGain: 0,
        masterGain: 1.0,
        lpfEnabled,
        lpfCutoffHz: cutoffHz,
        bitDepth: 16
      },
      true
    );

    // Descarta transiente inicial e mede RMS estável
    dsp.renderBlock(new Float32Array(512));
    const block = new Float32Array(2048);
    dsp.renderBlock(block);
    let sumSq = 0;
    for (let i = 0; i < block.length; i++) {
      sumSq += block[i] * block[i];
    }
    return Math.sqrt(sumSq / block.length);
  }

  const rmsBypass = measureRmsWithLpf(false, 900);
  const rmsClosed = measureRmsWithLpf(true, 900);
  const rmsOpen = measureRmsWithLpf(true, 7500);

  assert.ok(rmsBypass > 0.4, `Bypass baixo: ${rmsBypass}`);
  assert.ok(rmsClosed < rmsBypass * 0.18, `LPF 900 Hz deveria atenuar 4 kHz: closed=${rmsClosed}, bypass=${rmsBypass}`);
  assert.ok(rmsOpen > rmsBypass * 0.72, `LPF 7500 Hz deveria deixar 4 kHz passar aberto: open=${rmsOpen}, bypass=${rmsBypass}`);
});

test('dsp_engine (Fase 3): quantização 8-bit DAC vs 16-bit I2S preserva zero absoluto e reflete erro RMS', () => {
  assert.equal(quantizeSample(0, 8), 0);
  assert.equal(quantizeSample(1, 8), 1);
  assert.equal(quantizeSample(-1, 8), -1);
  assert.equal(quantizeSample(0.5, 16), 0.5);
  assert.equal(quantizeSample(0.005, 8), Math.round(0.005 * 128) / 128);

  const wave = new Int8Array(512);
  for (let i = 0; i < wave.length; i++) {
    wave[i] = Math.round(45 * Math.sin((2 * Math.PI * 5 * i) / wave.length));
  }

  function renderDepth(bitDepth) {
    const dsp = new DieselDspEngine(48000);
    dsp.setChannelBuffer('idle', wave, 48000);
    dsp.applyPhysicsState(
      {
        engineState: 'RUNNING',
        playbackRate: 1.0,
        idleGain: 0.45,
        revGain: 0,
        masterGain: 0.8,
        lpfEnabled: false,
        bitDepth
      },
      true
    );
    const out = new Float32Array(512);
    const stats = dsp.renderBlock(out);
    return { out, stats };
  }

  const res8 = renderDepth(8);
  const res16 = renderDepth(16);

  assert.equal(res8.stats.bitDepth, 8);
  assert.equal(res16.stats.bitDepth, 16);
  assert.ok(
    res8.stats.quantErrorRms > res16.stats.quantErrorRms * 50,
    `Erro 8-bit deveria superar muito o de 16-bit: q8=${res8.stats.quantErrorRms}, q16=${res16.stats.quantErrorRms}`
  );
  // Todos os valores em 8-bit devem cair exatamente nos degraus n / 128
  for (let i = 0; i < res8.out.length; i++) {
    const scaled = res8.out[i] * 128;
    assert.ok(Math.abs(scaled - Math.round(scaled)) < 1e-6);
  }
});

test('dsp_engine + h_parser (Fase 3): estresse completo 10 canais reais Scania V8 (6M OD + 6->3 + Jake + LPF + 8-bit)', async () => {
  const fileMap = {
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
  };

  const parsedBuffers = {};
  for (const [ch, fname] of Object.entries(fileMap)) {
    const text = await fs.readFile(path.join(SOUNDS_DIR, fname), 'utf8');
    parsedBuffers[ch] = parseSoundHeader(text, fname);
  }

  const phys = new EnginePhysics(
    {
      ...DEFAULT_ENGINE_CONFIG,
      gearboxMode: GEARBOX_MODES.AUTO,
      jakeBrakeAuto: true,
      lpfEnabled: true,
      bitDepth: 16
    },
    { initialState: ENGINE_STATE.OFF }
  );
  phys.setEventDurations({ startSeconds: 0.08, parkingBrakeSeconds: 0.08 });

  const dsp = new DieselDspEngine(48000);
  for (const [ch, wave] of Object.entries(parsedBuffers)) {
    dsp.setChannelBuffer(ch, wave.samples, wave.sampleRate, {
      loopEnabled: wave.loopEnabled,
      loopBegin: wave.loopBegin,
      loopEnd: wave.loopEnd
    });
  }

  const seenActive = new Set();
  const block = new Float32Array(128);

  phys.requestStart();
  const totalBlocks = 1750; // ~4.67 s @ 48kHz/128, garantindo Stopping (1.8 s) + ParkingBrake post-stop

  for (let b = 0; b < totalBlocks; b++) {
    if (b === 35) phys.setThrottlePercent(100); // arranca e sobe marchas em AUTO
    if (b === 520) phys.wastegateLatchedFactor = 1.0; // força eventos completos
    if (b === 700) {
      // força redução múltipla 6ª -> 3ª em MANUAL com pedal solto (grito + shifting)
      phys.setGearboxMode(GEARBOX_MODES.MANUAL);
      phys.virtualSpeed = 420;
      phys.currentGear = 6;
      phys.currentRpm = 420 * 0.78;
      phys.setThrottlePercent(0);
      phys.setGear(3);
    }
    if (b === 820) phys.setJakeBrakeManual(true);
    if (b === 920) {
      phys.setJakeBrakeManual(false);
      phys.updateConfig({ bitDepth: 8, clipMode: 'soft', clipDrive: 1.5 });
      phys.setHornActive(true);
    }
    if (b === 980) {
      phys.setHornActive(false);
      phys.requestStop();
    }

    const state = phys.step(128 / 48000);
    dsp.applyPhysicsState(state, false);
    const stats = dsp.renderBlock(block);

    for (const [k, active] of Object.entries(stats.activeSounds)) {
      if (active) seenActive.add(k);
    }

    for (let i = 0; i < block.length; i++) {
      assert.ok(Number.isFinite(block[i]), `NaN/Inf no bloco ${b}`);
      assert.ok(block[i] >= -1.0 && block[i] <= 1.0, `Fora de [-1, 1] no bloco ${b}`);
    }
  }

  for (const expectedCh of Object.keys(fileMap)) {
    assert.ok(seenActive.has(expectedCh), `Canal ${expectedCh} não foi ativado no estresse da Fase 3`);
  }
});
