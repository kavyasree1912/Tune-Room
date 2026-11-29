import type { Request, Response } from 'express';

const SAMPLE_RATE = 22050;
const CHANNELS = 2;
const BITS_PER_SAMPLE = 16;

interface TrackRecipe {
  durationSec: number;
  bpm: number;
  chords: number[][];
  bassRoots: number[];
  waveform: 'rhodes' | 'pad' | 'jazz' | 'synth' | 'house' | 'pluck';
}

const RECIPES: Record<string, TrackRecipe> = {
  'midnight-vinyl': {
    durationSec: 96,
    bpm: 75,
    chords: [
      [261.63, 311.13, 392.0, 466.16], // Cm9
      [233.08, 277.18, 349.23, 415.3], // Bbm7
      [207.65, 261.63, 311.13, 392.0], // Abmaj7
      [196.0, 246.94, 293.66, 349.23], // G7
    ],
    bassRoots: [130.81, 116.54, 103.83, 98.0],
    waveform: 'rhodes',
  },
  'analog-horizon': {
    durationSec: 108,
    bpm: 66,
    chords: [
      [220.0, 261.63, 329.63, 392.0], // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0], // G6
      [164.81, 196.0, 246.94, 293.66], // Em7
    ],
    bassRoots: [110.0, 87.31, 98.0, 82.41],
    waveform: 'pad',
  },
  'velvet-session': {
    durationSec: 90,
    bpm: 92,
    chords: [
      [293.66, 349.23, 440.0, 523.25], // Dm7
      [196.0, 246.94, 293.66, 349.23], // G7
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 392.0], // Am7
    ],
    bassRoots: [146.83, 98.0, 130.81, 110.0],
    waveform: 'jazz',
  },
  'neon-drift': {
    durationSec: 102,
    bpm: 105,
    chords: [
      [246.94, 293.66, 369.99, 440.0], // Bm7
      [196.0, 246.94, 293.66, 369.99], // Gmaj7
      [293.66, 369.99, 440.0, 554.37], // Dmaj7
      [220.0, 277.18, 329.63, 440.0], // A6
    ],
    bassRoots: [123.47, 98.0, 146.83, 110.0],
    waveform: 'synth',
  },
  'golden-pulse': {
    durationSec: 84,
    bpm: 118,
    chords: [
      [174.61, 207.65, 261.63, 311.13], // Fm7
      [233.08, 277.18, 349.23, 415.3], // Bbm7
      [207.65, 261.63, 311.13, 392.0], // Abmaj7
      [196.0, 233.08, 293.66, 349.23], // Gm7
    ],
    bassRoots: [87.31, 116.54, 103.83, 98.0],
    waveform: 'house',
  },
  'coastal-echo': {
    durationSec: 92,
    bpm: 84,
    chords: [
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 392.0], // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0], // G6
    ],
    bassRoots: [130.81, 110.0, 87.31, 98.0],
    waveform: 'pluck',
  },
};

const wavCache = new Map<string, Buffer>();

function synthesizeWav(slug: string): Buffer | null {
  const existing = wavCache.get(slug);
  if (existing) return existing;

  const recipe = RECIPES[slug];
  if (!recipe) return null;

  const totalSamples = Math.floor(recipe.durationSec * SAMPLE_RATE);
  const dataBytes = totalSamples * CHANNELS * (BITS_PER_SAMPLE / 8);
  const buffer = Buffer.allocUnsafe(44 + dataBytes);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8), 28);
  buffer.writeUInt16LE(CHANNELS * (BITS_PER_SAMPLE / 8), 32);
  buffer.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  const beatsPerSec = recipe.bpm / 60;
  const barSec = 4 / beatsPerSec;
  const twoPi = Math.PI * 2;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const barFloat = t / barSec;
    const barIdx = Math.floor(barFloat) % recipe.chords.length;
    const barPos = barFloat - Math.floor(barFloat);
    const beatFloat = t * beatsPerSec;
    const beatPos = beatFloat - Math.floor(beatFloat);
    const eighthFloat = beatFloat * 2;
    const eighthIdx = Math.floor(eighthFloat);
    const eighthPos = eighthFloat - eighthIdx;

    const chord = recipe.chords[barIdx];
    const bassFreq = recipe.bassRoots[barIdx];

    // Smooth fade-in and fade-out at track boundaries
    let masterEnv = 1.0;
    if (t < 1.2) masterEnv = t / 1.2;
    else if (t > recipe.durationSec - 2.0) masterEnv = Math.max(0, (recipe.durationSec - t) / 2.0);

    // Chord envelope
    let chordEnv = 0.55;
    if (recipe.waveform === 'rhodes' || recipe.waveform === 'jazz') {
      chordEnv = Math.min(1, barPos * 14) * Math.exp(-barPos * 1.8);
    } else if (recipe.waveform === 'pad') {
      chordEnv = 0.45 + 0.35 * Math.sin(Math.PI * barPos);
    } else if (recipe.waveform === 'house') {
      // Sidechain pump on every beat
      chordEnv = 0.2 + 0.65 * Math.min(1, beatPos * 2.2);
    } else if (recipe.waveform === 'pluck') {
      chordEnv = Math.exp(-eighthPos * 4.5);
    } else if (recipe.waveform === 'synth') {
      chordEnv = 0.35 + 0.35 * Math.exp(-beatPos * 2.5);
    }

    let left = 0;
    let right = 0;

    // Warm polyphonic chord voices with subtle stereo detune
    for (let v = 0; v < chord.length; v++) {
      const freq = chord[v];
      const pan = (v / (chord.length - 1)) * 0.6 - 0.3; // -0.3 to +0.3
      const lGain = Math.cos(((pan + 1) * Math.PI) / 4);
      const rGain = Math.sin(((pan + 1) * Math.PI) / 4);

      let voice = Math.sin(twoPi * freq * t);
      if (recipe.waveform === 'rhodes' || recipe.waveform === 'jazz') {
        voice += 0.25 * Math.sin(twoPi * freq * 2 * t) * Math.exp(-barPos * 4);
      } else if (recipe.waveform === 'synth' || recipe.waveform === 'pad') {
        voice = 0.65 * voice + 0.35 * Math.sin(twoPi * (freq * 1.003) * t);
      } else if (recipe.waveform === 'pluck') {
        voice += 0.3 * Math.sin(twoPi * freq * 2 * t) * Math.exp(-eighthPos * 6);
      }

      const amp = voice * chordEnv * 0.11;
      left += amp * lGain;
      right += amp * rGain;
    }

    // Melodic arpeggio / top line
    const arpNote = chord[(eighthIdx + barIdx) % chord.length] * 2;
    const arpEnv = Math.min(1, eighthPos * 25) * Math.exp(-eighthPos * 3.8);
    const arpSig = Math.sin(twoPi * arpNote * t) * arpEnv * 0.085;
    left += arpSig * 0.85;
    right += arpSig * 1.0;

    // Warm sub bass
    const bassEnv = Math.min(1, beatPos * 16) * Math.exp(-beatPos * 2.1);
    const bassSig =
      (Math.sin(twoPi * bassFreq * t) + 0.25 * Math.sin(twoPi * bassFreq * 2 * t)) *
      bassEnv *
      0.16;
    left += bassSig;
    right += bassSig;

    // Gentle pulse / kick thump on beats 1 & 3 (or 1,2,3,4 for house)
    const beatInBar = Math.floor(beatFloat) % 4;
    let perc = 0;
    if (recipe.waveform === 'house' || beatInBar === 0 || beatInBar === 2) {
      if (beatPos < 0.14) {
        const kickFreq = 52 + 95 * Math.exp(-beatPos * 38);
        perc += Math.sin(twoPi * kickFreq * beatPos) * Math.exp(-beatPos * 22) * 0.22;
      }
    }
    // Soft brushed hi-hat on off-beats (deterministic pseudo-noise)
    if (eighthIdx % 2 === 1 && eighthPos < 0.06) {
      const noise = Math.sin(i * 12.9898) * 43758.5453;
      const frac = (noise - Math.floor(noise)) * 2 - 1;
      perc += frac * Math.exp(-eighthPos * 55) * 0.035;
    }

    left = Math.max(-0.95, Math.min(0.95, (left + perc) * masterEnv));
    right = Math.max(-0.95, Math.min(0.95, (right + perc) * masterEnv));

    const offset = 44 + i * 4;
    buffer.writeInt16LE(Math.round(left * 32767), offset);
    buffer.writeInt16LE(Math.round(right * 32767), offset + 2);
  }

  wavCache.set(slug, buffer);
  return buffer;
}

export function serveSampleAudio(req: Request, res: Response): void {
  const slug = String(req.params.slug || '').replace(/[^a-z0-9-]/gi, '');
  const wav = synthesizeWav(slug);
  if (!wav) {
    res.status(404).json({ error: 'Audio sample not found.' });
    return;
  }

  const totalSize = wav.length;
  const range = req.headers.range;
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=86400');

  const maxChunkBytes = process.env.VERCEL ? 3_000_000 : totalSize;

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const requestedEnd = match[2] ? Math.min(parseInt(match[2], 10), totalSize - 1) : totalSize - 1;
    const end = Math.min(requestedEnd, start + maxChunkBytes - 1);
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(end - start + 1));
    res.end(wav.subarray(start, end + 1));
    return;
  }

  if (totalSize > maxChunkBytes) {
    const end = maxChunkBytes - 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes 0-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(end + 1));
    res.end(wav.subarray(0, end + 1));
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  res.end(wav);
}
