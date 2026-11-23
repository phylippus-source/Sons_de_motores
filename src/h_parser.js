/**
 * Leitor Clean-Room de arquivos de som .h do Rc_Engine_Sound_ESP32 e gerador de ondas sintéticas.
 * Zero dependências de DOM ou Web Audio API para fácil validação e porte.
 */

const SAMPLE_RATE_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?sampleRate)\s*=\s*(\d+)/i;
const SAMPLE_COUNT_REGEX = /const\s+(?:unsigned\s+int|uint\d+_t|int)\s+((?:[a-zA-Z_]\w*)?sampleCount)\s*=\s*(\d+)/i;
const SAMPLES_ARRAY_REGEX = /const\s+(?:signed\s+char|int8_t)\s+((?:[a-zA-Z_]\w*)?samples)\s*\[\s*\d*\s*\]\s*(?:PROGMEM\s*)?=\s*\{([\s\S]*?)\}\s*;/i;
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
 * Faz o parse de um arquivo de som .h no formato `signed char[]` + `sampleRate` + `sampleCount`.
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

  return {
    name: fileName,
    symbolName,
    sampleRate,
    sampleCount: samples.length,
    declaredSampleCount,
    durationMs: (samples.length / sampleRate) * 1000,
    samples,
    isSynthetic: false,
    warnings
  };
}

function buildPeriodicWave(sampleCount, sampleRate, name, symbolName, computeRawSample) {
  const safeCount = Math.max(64, Math.trunc(sampleCount));
  const safeRate = Math.max(1000, Math.trunc(sampleRate));
  const raw = new Float64Array(safeCount);
  let maxAbs = 0;
  let sum = 0;

  for (let i = 0; i < safeCount; i++) {
    const t = i / safeCount;
    const value = computeRawSample(t);
    raw[i] = value;
    sum += value;
    const abs = Math.abs(value);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }

  const dcOffset = sum / safeCount;
  const scale = maxAbs > 0 ? 96 / maxAbs : 1;
  const samples = new Int8Array(safeCount);

  for (let i = 0; i < safeCount; i++) {
    const centered = Math.round((raw[i] - dcOffset) * scale);
    samples[i] = Math.max(-128, Math.min(127, centered));
  }

  return {
    name,
    symbolName,
    sampleRate: safeRate,
    sampleCount: samples.length,
    declaredSampleCount: samples.length,
    durationMs: (samples.length / safeRate) * 1000,
    samples,
    isSynthetic: true,
    warnings: []
  };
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
