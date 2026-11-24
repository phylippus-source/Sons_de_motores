/**
 * Leitor Clean-Room de arquivos de som .h do Rc_Engine_Sound_ESP32 e geradores de ondas sintéticas.
 * Zero dependências de DOM ou Web Audio API para fácil validação e porte.
 */

const SAMPLE_RATE_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?sampleRate)\s*=\s*(\d+)/i;
const SAMPLE_COUNT_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?sampleCount)\s*=\s*(\d+)/i;
const SAMPLES_ARRAY_REGEX = /const\s+(?:signed\s+char|int8_t)\s+((?:[a-zA-Z_]\w*)?samples)\s*\[\s*\d*\s*\]\s*(?:PROGMEM\s*)?=\s*\{([\s\S]*?)\}\s*;/i;
const LOOP_DEFINE_REGEX = /#\s*define\s+(?:HORN_LOOP|SIREN_LOOP|REVERSING_LOOP)\b/i;
const LOOP_BEGIN_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?loopBegin)\s*=\s*(\d+)/i;
const LOOP_END_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?loopEnd)\s*=\s*(\d+)/i;
const INTEGER_TOKEN_REGEX = /^-?\d+$/;

/**
 * Remove comentários de bloco e linha em código C/C++.
 * @param {string} sourceText
 * @returns {string}
 */
export function stripCComments(sourceText) {
  if (typeof sourceText !== 'string') {
    throw new TypeError('O conteúdo do arquivo .h deve ser uma string.');
  }
  return sourceText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Faz o parse de um arquivo de som .h no formato `signed char[]` + `sampleRate` + `sampleCount`
 * e metadados opcionais de loop (`HORN_LOOP`, `*LoopBegin`, `*LoopEnd`).
 * @param {string} sourceText
 * @param {string} [fileName='unknown.h']
 */
export function parseSoundHeader(sourceText, fileName = 'unknown.h') {
  const cleanText = stripCComments(sourceText);
  const warnings = [];

  const rateMatch = cleanText.match(SAMPLE_RATE_REGEX);
  if (!rateMatch) {
    throw new Error(`[${fileName}] Declaração de sampleRate não encontrada.`);
  }
  const sampleRate = Number.parseInt(rateMatch[2], 10);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`[${fileName}] sampleRate inválido: "${rateMatch[2]}".`);
  }

  let declaredSampleCount = null;
  const countMatch = cleanText.match(SAMPLE_COUNT_REGEX);
  if (countMatch) {
    declaredSampleCount = Number.parseInt(countMatch[2], 10);
  } else {
    warnings.push('Declaração de sampleCount ausente; usando tamanho real do array.');
  }

  const arrayMatch = cleanText.match(SAMPLES_ARRAY_REGEX);
  if (!arrayMatch) {
    throw new Error(`[${fileName}] Array signed char/int8_t de amostras não encontrado.`);
  }

  const symbolName = arrayMatch[1];
  const rawTokens = arrayMatch[2].split(',');
  const parsedValues = [];
  let clampedCount = 0;

  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i].trim();
    if (token.length === 0) {
      continue;
    }
    if (!INTEGER_TOKEN_REGEX.test(token)) {
      throw new Error(`[${fileName}] Token inválido no índice ${parsedValues.length}: "${token}".`);
    }
    let val = Number.parseInt(token, 10);
    if (val < -128) {
      val = -128;
      clampedCount++;
    } else if (val > 127) {
      val = 127;
      clampedCount++;
    }
    parsedValues.push(val);
  }

  if (parsedValues.length === 0) {
    throw new Error(`[${fileName}] Array "${symbolName}" não contém amostras.`);
  }

  if (clampedCount > 0) {
    warnings.push(`${clampedCount} amostra(s) fora de [-128, 127] foram limitadas (clamp).`);
  }

  const samples = new Int8Array(parsedValues);
  if (declaredSampleCount !== null && declaredSampleCount !== samples.length) {
    warnings.push(
      `sampleCount declarado (${declaredSampleCount}) difere da quantidade real (${samples.length}); usando ${samples.length}.`
    );
  }

  const hasLoopDefine = LOOP_DEFINE_REGEX.test(cleanText);
  const loopBeginMatch = cleanText.match(LOOP_BEGIN_REGEX);
  const loopEndMatch = cleanText.match(LOOP_END_REGEX);

  let loopEnabled = false;
  let loopBegin = 0;
  let loopEnd = 0;

  if (loopBeginMatch && loopEndMatch) {
    const rawBegin = Number.parseInt(loopBeginMatch[2], 10);
    const rawEnd = Number.parseInt(loopEndMatch[2], 10);
    if (
      hasLoopDefine &&
      Number.isFinite(rawBegin) &&
      Number.isFinite(rawEnd) &&
      rawBegin >= 0 &&
      rawEnd > rawBegin &&
      rawEnd < samples.length
    ) {
      loopEnabled = true;
      loopBegin = rawBegin;
      loopEnd = rawEnd;
    } else if (hasLoopDefine) {
      warnings.push(`Pontos de loop inválidos (${rawBegin}..${rawEnd}); loop desativado.`);
    }
  } else if (hasLoopDefine) {
    warnings.push('Macro de loop definida, mas loopBegin/loopEnd ausentes; loop desativado.');
  }

  return {
    name: fileName,
    symbolName,
    sampleRate,
    sampleCount: samples.length,
    declaredSampleCount,
    durationMs: (samples.length / sampleRate) * 1000,
    samples,
    loopEnabled,
    loopBegin,
    loopEnd,
    isSynthetic: false,
    warnings
  };
}

function createPrng(initialSeed) {
  let state = initialSeed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0x100000000) * 2 - 1;
  };
}

function finalizeWave(raw, sampleRate, name, symbolName, peakTarget = 96, loopMeta = null) {
  const safeCount = raw.length;
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  let maxAbs = 0;
  let sum = 0;

  for (let i = 0; i < safeCount; i++) {
    const value = raw[i];
    sum += value;
    const abs = Math.abs(value);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }

  const dcOffset = sum / safeCount;
  const scale = maxAbs > 0 ? peakTarget / maxAbs : 1;
  const samples = new Int8Array(safeCount);

  for (let i = 0; i < safeCount; i++) {
    const centered = Math.round((raw[i] - dcOffset) * scale);
    samples[i] = Math.max(-128, Math.min(127, centered));
  }

  const loopEnabled = Boolean(
    loopMeta &&
      loopMeta.loopEnabled &&
      loopMeta.loopBegin >= 0 &&
      loopMeta.loopEnd > loopMeta.loopBegin &&
      loopMeta.loopEnd < safeCount
  );

  return {
    name,
    symbolName,
    sampleRate: safeRate,
    sampleCount: safeCount,
    declaredSampleCount: safeCount,
    durationMs: (safeCount / safeRate) * 1000,
    samples,
    loopEnabled,
    loopBegin: loopEnabled ? loopMeta.loopBegin : 0,
    loopEnd: loopEnabled ? loopMeta.loopEnd : 0,
    isSynthetic: true,
    warnings: []
  };
}

function buildPeriodicWave(sampleCount, sampleRate, name, symbolName, computeRawSample) {
  const safeCount = Math.max(64, Math.trunc(sampleCount));
  const raw = new Float64Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    raw[i] = computeRawSample(i / safeCount);
  }
  return finalizeWave(raw, sampleRate, name, symbolName, 96);
}

/**
 * Gera uma onda sintética contínua de marcha lenta (Idle) sem clique de emenda e DC próximo a zero.
 */
export function createSyntheticIdleWave(sampleRate = 22050, sampleCount = 4410) {
  const twoPi = Math.PI * 2;
  const baseCycles = 8; // 8 pulsos em 200 ms -> 40 Hz fundamental (cadência V8)

  return buildPeriodicWave(
    sampleCount,
    sampleRate,
    'synthetic_idle (fallback)',
    'samples',
    (t) => {
      const base = twoPi * baseCycles * t;
      const cadenceMod = 1 + 0.14 * Math.sin(twoPi * 2 * t) + 0.08 * Math.cos(twoPi * t);
      const harmonicBody =
        1.0 * Math.sin(base) +
        0.55 * Math.sin(2 * base + 0.3) +
        0.35 * Math.sin(3 * base) +
        0.25 * Math.sin(4 * base + 0.6) +
        0.15 * Math.sin(6 * base);
      return harmonicBody * cadenceMod;
    }
  );
}

/**
 * Gera uma onda sintética contínua de aceleração/carga (Rev) com espectro mais rico.
 */
export function createSyntheticRevWave(sampleRate = 22050, sampleCount = 4410) {
  const twoPi = Math.PI * 2;
  const baseCycles = 8;

  return buildPeriodicWave(
    sampleCount,
    sampleRate,
    'synthetic_rev (fallback)',
    'revSamples',
    (t) => {
      const base = twoPi * baseCycles * t;
      const rumble = 1 + 0.1 * Math.sin(twoPi * 2 * t);
      const richHarmonics =
        0.9 * Math.sin(base) +
        0.75 * Math.sin(2 * base + 0.2) +
        0.6 * Math.sin(3 * base + 0.4) +
        0.45 * Math.sin(4 * base) +
        0.32 * Math.sin(5 * base + 0.5) +
        0.24 * Math.sin(6 * base) +
        0.18 * Math.sin(7 * base + 0.3) +
        0.14 * Math.sin(8 * base) +
        0.1 * Math.sin(9 * base);
      return richHarmonics * rumble;
    }
  );
}

/**
 * Gera som sintético de partida (cranking + ignição diesel, ~0.95 s).
 */
export function createSyntheticStartWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.round(safeRate * 0.95);
  const raw = new Float64Array(count);
  const rand = createPrng(0x51a7001);
  const twoPi = Math.PI * 2;
  let phase = 0;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const progress = i / count;
    const crankMod =
      progress < 0.72
        ? 0.45 + 0.55 * Math.pow(Math.max(0, Math.sin(twoPi * 5.2 * t)), 2)
        : 1.0 - (progress - 0.72) * 1.4;
    const freq =
      progress < 0.72 ? 68 + 18 * Math.sin(twoPi * 5.2 * t) : 45 + (1 - progress) * 90;
    phase += (twoPi * freq) / safeRate;

    const starterWhine = progress < 0.72 ? 0.3 * Math.sin(twoPi * 360 * t) : 0;
    const body = Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase);
    const fadeIn = Math.min(1, i / (safeRate * 0.03));
    const fadeOut = Math.min(1, (count - 1 - i) / (safeRate * 0.08));
    raw[i] = (body * crankMod + starterWhine + 0.15 * rand() * crankMod) * fadeIn * fadeOut;
  }

  return finalizeWave(raw, safeRate, 'synthetic_start (fallback)', 'startSamples', 100);
}

/**
 * Gera transiente sintético de combustão Diesel Knock (~8 ms, taxa fixa).
 */
export function createSyntheticKnockWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.max(64, Math.round(safeRate * 0.008));
  const raw = new Float64Array(count);
  const rand = createPrng(0x4b4e4f43);
  const twoPi = Math.PI * 2;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const env = Math.exp(-t * 420) * Math.min(1, i / 4);
    const metallic = Math.sin(twoPi * 680 * t) + 0.65 * Math.sin(twoPi * 1240 * t);
    const punch = 1.2 * Math.sin(twoPi * 190 * t);
    raw[i] = (punch + 0.7 * metallic + 0.35 * rand()) * env;
  }

  return finalizeWave(raw, safeRate, 'synthetic_knock (fallback)', 'knockSamples', 112);
}

/**
 * Gera espirro sintético de Wastegate / blowoff com flutter (~0.45 s).
 */
export function createSyntheticWastegateWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.round(safeRate * 0.45);
  const raw = new Float64Array(count);
  const rand = createPrng(0x77617374);
  const twoPi = Math.PI * 2;
  let lp = 0;
  let hp = 0;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const noise = rand();
    lp += 0.35 * (noise - lp);
    hp += 0.08 * (lp - hp);
    const band = lp - hp;
    const flutter = 0.55 + 0.45 * Math.sin(twoPi * 18 * t);
    const env = Math.exp(-t * 6.5) * Math.min(1, i / (safeRate * 0.015));
    raw[i] = (band * 1.4 + 0.18 * Math.sin(twoPi * (1400 - t * 900) * t)) * flutter * env;
  }

  return finalizeWave(raw, safeRate, 'synthetic_wastegate (fallback)', 'wastegateSamples', 100);
}

/**
 * Gera descarga pneumática sintética de freio a ar (~0.35 s).
 */
export function createSyntheticAirBrakeWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.round(safeRate * 0.35);
  const raw = new Float64Array(count);
  const rand = createPrng(0x41495242);
  let lp = 0;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const noise = rand();
    lp += 0.18 * (noise - lp);
    const hiss = noise - lp;
    const env = Math.exp(-t * 9.5) * Math.min(1, i / (safeRate * 0.008));
    raw[i] = hiss * env;
  }

  return finalizeWave(raw, safeRate, 'synthetic_air_brake (fallback)', 'brakeSamples', 96);
}

/**
 * Gera descarga sintética mais grave/longa de freio de estacionamento (~0.60 s).
 */
export function createSyntheticParkingBrakeWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.round(safeRate * 0.6);
  const raw = new Float64Array(count);
  const rand = createPrng(0x5041524b);
  let lp = 0;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const noise = rand();
    lp += 0.25 * (noise - lp);
    const env = Math.exp(-t * 4.8) * Math.min(1, i / (safeRate * 0.02));
    raw[i] = (lp * 0.8 + (noise - lp) * 0.6) * env;
  }

  return finalizeWave(
    raw,
    safeRate,
    'synthetic_parking_brake (fallback)',
    'parkingBrakeSamples',
    96
  );
}

/**
 * Gera buzina pneumática bitonal sintética com pontos de loop contínuo (`HORN_LOOP`).
 */
export function createSyntheticHornWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const loopPeriodSamples = Math.max(64, Math.round(safeRate / 50));
  const attackSamples = loopPeriodSamples * 3;
  const sustainLoops = 6;
  const releaseSamples = loopPeriodSamples * 5;
  const count = attackSamples + loopPeriodSamples * sustainLoops + releaseSamples;
  const raw = new Float64Array(count);
  const twoPi = Math.PI * 2;
  const baseHz = safeRate / loopPeriodSamples;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const chord =
      0.85 * Math.sin(twoPi * baseHz * 6 * t) +
      0.75 * Math.sin(twoPi * baseHz * 7.5 * t) +
      0.55 * Math.sin(twoPi * baseHz * 9 * t) +
      0.35 * Math.sin(twoPi * baseHz * 12 * t) +
      0.2 * Math.sin(twoPi * baseHz * 15 * t);

    let env = 1.0;
    if (i < attackSamples) {
      env = i / attackSamples;
    } else if (i >= count - releaseSamples) {
      env = (count - 1 - i) / releaseSamples;
    }
    raw[i] = chord * env;
  }

  const loopBegin = attackSamples;
  const loopEnd = attackSamples + loopPeriodSamples * 2;
  return finalizeWave(raw, safeRate, 'synthetic_horn (fallback)', 'hornSamples', 100, {
    loopEnabled: true,
    loopBegin,
    loopEnd
  });
}

/**
 * Gera som sintético de troca de marcha (engate mecânico + sopro pneumático curto, ~0.17 s).
 */
export function createSyntheticShiftingWave(sampleRate = 22050) {
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const count = Math.round(safeRate * 0.17);
  const raw = new Float64Array(count);
  const rand = createPrng(0x53484946);
  const twoPi = Math.PI * 2;
  let lp = 0;

  for (let i = 0; i < count; i++) {
    const t = i / safeRate;
    const noise = rand();
    lp += 0.22 * (noise - lp);
    const puff = noise - lp;

    const clunkEnv = Math.exp(-t * 58) * Math.min(1, i / (safeRate * 0.002));
    const clunk =
      (Math.sin(twoPi * 165 * t) + 0.7 * Math.sin(twoPi * 410 * t) + 0.45 * Math.sin(twoPi * 890 * t)) *
      clunkEnv;

    const puffProgress = Math.max(0, t - 0.03);
    const puffEnv = t > 0.03 ? Math.exp(-puffProgress * 22) * Math.min(1, puffProgress / 0.01) : 0;
    const fadeOut = Math.min(1, (count - 1 - i) / (safeRate * 0.012));
    raw[i] = (clunk * 0.9 + puff * puffEnv * 0.85) * fadeOut;
  }

  return finalizeWave(raw, safeRate, 'synthetic_shifting (fallback)', 'shiftingSamples', 100);
}

/**
 * Gera onda periódica sintética de freio-motor Jake Brake (descompressão grave em 4 pulsos/ciclo).
 */
export function createSyntheticJakeBrakeWave(sampleRate = 22050, sampleCount = 4410) {
  const twoPi = Math.PI * 2;
  const baseCycles = 8;

  return buildPeriodicWave(
    sampleCount,
    sampleRate,
    'synthetic_jake_brake (fallback)',
    'jakeBrakeSamples',
    (t) => {
      const base = twoPi * baseCycles * t;
      const compressionPulse = 0.35 + 0.65 * Math.pow(0.5 - 0.5 * Math.cos(twoPi * 4 * t), 1.4);
      const exhaustBark =
        1.0 * Math.sin(base) +
        0.65 * Math.sin(3 * base + 0.25) +
        0.4 * Math.sin(5 * base + 0.5) +
        0.25 * Math.sin(7 * base) +
        0.2 * Math.sin(2 * base + 0.4);
      return exhaustBark * compressionPulse;
    }
  );
}

/**
 * Cria o conjunto completo de fallbacks sintéticos de 10 canais (Fases 1–3).
 */
export function createSyntheticSoundPack(sampleRate = 22050) {
  return {
    idle: createSyntheticIdleWave(sampleRate),
    rev: createSyntheticRevWave(sampleRate),
    start: createSyntheticStartWave(sampleRate),
    knock: createSyntheticKnockWave(sampleRate),
    wastegate: createSyntheticWastegateWave(sampleRate),
    airBrake: createSyntheticAirBrakeWave(sampleRate),
    parkingBrake: createSyntheticParkingBrakeWave(sampleRate),
    horn: createSyntheticHornWave(sampleRate),
    shifting: createSyntheticShiftingWave(sampleRate),
    jakeBrake: createSyntheticJakeBrakeWave(sampleRate)
  };
}
