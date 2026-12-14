import { midiToFrequency } from './music';

let context;
let masterGain;
let activeNodes = new Set();
let activeSources = new Set();
let requestedMasterVolume = 0.8;

function getContext() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) throw new Error('This browser does not support Web Audio.');
  if (!context) {
    context = new Context();
    masterGain = context.createGain();
    masterGain.gain.value = requestedMasterVolume;
    masterGain.connect(context.destination);
  }
  if (context.state === 'suspended') context.resume();
  return context;
}

function makeDistortionCurve(amount = 20) {
  const samples = 44100;
  const curve = new Float32Array(samples);
  const k = Math.max(0, amount);
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

function impulseResponse(ctx, seconds = 1.4, decay = 2.2) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
  }
  return impulse;
}

export function setMasterVolume(value) {
  requestedMasterVolume = Math.max(0, Math.min(1, Number(value)));
  if (context && masterGain) masterGain.gain.setTargetAtTime(requestedMasterVolume, context.currentTime, 0.015);
}

export function playMidiNote({ midi, duration = 0.42, velocity = 0.85, sound = 'overdrive', technique = 'normal', bendSemitones = 2, slideSemitones = 2, effects = {}, volume = 0.85 }) {
  const ctx = getContext();
  const now = ctx.currentTime + 0.015;
  const baseFrequency = midiToFrequency(Number(midi));
  const length = Math.max(0.08, Math.min(8, duration));
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  const panner = ctx.createStereoPanner();
  const output = ctx.createGain();
  const drive = Number(effects.drive ?? (sound === 'overdrive' ? 0.45 : 0));
  const cry = Number(effects.cry || 0);
  const delayAmount = Number(effects.delay || 0);
  const reverbAmount = Number(effects.reverb || 0);
  const chorusAmount = Number(effects.chorus || 0);
  const inputGain = ctx.createGain();
  const chainStart = inputGain;
  const oscillators = [];
  const modulators = [];

  inputGain.gain.value = Number(effects.gain ?? 0.8) * volume;
  filter.type = sound === 'acoustic' ? 'lowpass' : 'lowpass';
  filter.frequency.value = cry > 0.01 ? 1800 : sound === 'acoustic' ? 5200 : 7800;
  filter.Q.value = 0.7 + cry * 9;
  panner.pan.value = 0;
  output.gain.value = 1;

  chainStart.connect(gain);
  gain.connect(filter);
  let lastNode = filter;
  if (drive > 0.005 && ['overdrive', 'clean', 'acoustic'].includes(sound)) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = makeDistortionCurve(drive * 90);
    shaper.oversample = '4x';
    lastNode.connect(shaper);
    lastNode = shaper;
  }
  const wahLfo = ctx.createOscillator();
  const wahDepth = ctx.createGain();
  if (cry > 0.01) {
    wahLfo.frequency.value = technique === 'vibrato' ? 4.5 : 1.8;
    wahDepth.gain.value = 1550 * cry;
    wahLfo.connect(wahDepth);
    wahDepth.connect(filter.frequency);
    wahLfo.start(now);
    wahLfo.stop(now + length + 0.08);
    activeSources.add(wahLfo);
    modulators.push(wahLfo);
  }

  let delay;
  let feedback;
  let reverb;
  let chorusDelay;
  let chorusLfo;
  let chorusDepth;
  if (delayAmount > 0.005) {
    delay = ctx.createDelay(2);
    delay.delayTime.value = Math.max(0.05, Math.min(1.2, Number(effects.delayTime || 0.28)));
    feedback = ctx.createGain();
    feedback.gain.value = Math.min(0.68, delayAmount * 0.62);
    const wet = ctx.createGain();
    wet.gain.value = delayAmount;
    lastNode.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    wet.connect(panner);
  }
  if (reverbAmount > 0.005) {
    reverb = ctx.createConvolver();
    reverb.buffer = impulseResponse(ctx, 1.5 + reverbAmount * 3.5, 1.8);
    const wet = ctx.createGain();
    wet.gain.value = reverbAmount;
    lastNode.connect(reverb);
    reverb.connect(wet);
    wet.connect(panner);
  }
  if (chorusAmount > 0.005) {
    chorusDelay = ctx.createDelay(0.06);
    chorusDelay.delayTime.value = 0.022;
    chorusLfo = ctx.createOscillator();
    chorusDepth = ctx.createGain();
    const wet = ctx.createGain();
    chorusLfo.frequency.value = 0.18 + chorusAmount * 0.7;
    chorusDepth.gain.value = chorusAmount * 0.006;
    wet.gain.value = chorusAmount * 0.55;
    chorusLfo.connect(chorusDepth);
    chorusDepth.connect(chorusDelay.delayTime);
    chorusLfo.start(now);
    chorusLfo.stop(now + length + 0.08);
    activeSources.add(chorusLfo);
    modulators.push(chorusLfo);
    lastNode.connect(chorusDelay);
    chorusDelay.connect(wet);
    wet.connect(panner);
  }
  lastNode.connect(panner);
  panner.connect(output);
  output.connect(masterGain);

  const waves = technique === 'harmonic' ? ['sine'] : sound === 'acoustic' ? ['triangle', 'sine'] : sound === 'piano' ? ['sine', 'triangle'] : sound === 'bass' ? ['sawtooth'] : ['sawtooth', 'triangle'];
  for (let index = 0; index < waves.length; index += 1) {
    const oscillator = ctx.createOscillator();
    const voiceGain = ctx.createGain();
    oscillator.type = waves[index];
    oscillator.frequency.setValueAtTime(baseFrequency * (index === 1 ? 1.003 : 1), now);
    voiceGain.gain.value = index === 0 ? 0.72 : 0.28;
    oscillator.connect(voiceGain);
    voiceGain.connect(chainStart);
    oscillator.start(now);
    oscillator.stop(now + length + 0.12);
    oscillators.push(oscillator);
    activeSources.add(oscillator);
  }

  const peak = Math.max(0.001, Math.min(1, velocity)) * 0.19;
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peak, now + 0.012);
  const decayFactor = sound === 'piano' ? 0.12 : sound === 'acoustic' ? 0.38 : 0.68;
  gain.gain.setTargetAtTime(peak * decayFactor, now + 0.035, Math.max(0.08, length * 0.35));
  if (technique === 'palm-mute') gain.gain.setTargetAtTime(0.0001, now + 0.09, 0.045);
  if (technique === 'bend' || technique === 'bend-release' || technique === 'pre-bend') {
    const endFrequency = baseFrequency * Math.pow(2, Number(bendSemitones || 2) / 12);
    for (const oscillator of oscillators) {
      const start = technique === 'pre-bend' ? endFrequency : baseFrequency;
      oscillator.frequency.setValueAtTime(start, now);
      if (technique === 'pre-bend') {
        oscillator.frequency.setValueAtTime(endFrequency, now);
      } else {
        oscillator.frequency.linearRampToValueAtTime(endFrequency, now + length * 0.55);
      }
      if (technique === 'bend-release') oscillator.frequency.linearRampToValueAtTime(baseFrequency, now + length * 0.92);
    }
  } else if (technique === 'slide-up' || technique === 'slide-down') {
    const range = Math.max(1, Math.min(12, Number(slideSemitones || 2)));
    const startFrequency = baseFrequency * Math.pow(2, (technique === 'slide-up' ? -range : range) / 12);
    for (const oscillator of oscillators) {
      oscillator.frequency.setValueAtTime(startFrequency, now);
      oscillator.frequency.linearRampToValueAtTime(baseFrequency, now + Math.min(0.35, length * 0.65));
    }
  } else if (technique === 'vibrato') {
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    lfo.frequency.value = 5.2;
    depth.gain.value = baseFrequency * 0.012;
    lfo.connect(depth);
    oscillators[0].frequency.setValueAtTime(baseFrequency, now);
    depth.connect(oscillators[0].frequency);
    lfo.start(now + 0.05);
    lfo.stop(now + length + 0.03);
    activeSources.add(lfo);
    modulators.push(lfo);
  }

  gain.gain.setValueAtTime(peak, now + 0.01);
  gain.gain.setTargetAtTime(0.0001, now + length, 0.06);
  const cleanup = window.setTimeout(() => {
    for (const node of [gain, filter, panner, output, inputGain, delay, feedback, reverb, chorusDelay, chorusLfo, chorusDepth, wahLfo, wahDepth, ...oscillators]) {
      try { node?.disconnect(); } catch { /* already disconnected */ }
    }
    activeNodes.delete(cleanup);
    for (const source of [...oscillators, ...modulators]) activeSources.delete(source);
  }, (length + 4) * 1000);
  activeNodes.add(cleanup);
  return cleanup;
}

export function stopAllNotes() {
  for (const source of activeSources) {
    try { source.stop(); } catch { /* source may already have stopped */ }
  }
  activeSources.clear();
}

export async function decodeAudioFile(file) {
  const ctx = getContext();
  const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
  return buffer;
}

export async function toAnalysisWav(file, targetRate = 22050) {
  const buffer = await decodeAudioFile(file);
  const length = Math.ceil(buffer.duration * targetRate);
  const mono = new Float32Array(length);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  for (let i = 0; i < length; i += 1) {
    const sourceIndex = i * buffer.sampleRate / targetRate;
    const index = Math.floor(sourceIndex);
    const fraction = sourceIndex - index;
    let value = 0;
    for (const channel of channels) {
      const a = channel[index] || 0;
      const b = channel[Math.min(index + 1, channel.length - 1)] || 0;
      value += a + (b - a) * fraction;
    }
    mono[i] = value / channels.length;
  }
  const pcm = new ArrayBuffer(44 + mono.length * 2);
  const view = new DataView(pcm);
  const write = (offset, value) => [...value].forEach((character, i) => view.setUint8(offset + i, character.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + mono.length * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data');
  view.setUint32(40, mono.length * 2, true);
  for (let i = 0; i < mono.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new File([pcm], `${file.name.replace(/\.[^.]+$/, '') || 'audio'}-analysis.wav`, { type: 'audio/wav' });
}


export function playDrumHit(midi, velocity = 0.85, volume = 0.85) {
  const ctx = getContext();
  const now = ctx.currentTime + 0.01;
  const output = ctx.createGain();
  output.gain.value = Math.max(0, Math.min(1, velocity * volume));
  output.connect(masterGain);
  const pitch = Number(midi);
  const drumSources = [];
  const stop = (node, seconds) => { try { node.start(now); node.stop(now + seconds); } catch { /* ignore */ } };
  if (pitch === 36 || pitch === 35) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch === 35 ? 92 : 125, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
    amp.gain.setValueAtTime(0.9, now);
    amp.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(amp); amp.connect(output); stop(osc, 0.44); activeSources.add(osc); drumSources.push(osc);
  } else {
    const length = Math.floor(ctx.sampleRate * 0.32);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    filter.type = pitch === 42 || pitch === 44 || pitch === 46 || pitch === 51 ? 'highpass' : 'bandpass';
    filter.frequency.value = pitch === 42 || pitch === 44 || pitch === 46 ? 7200 : pitch === 38 || pitch === 39 ? 1900 : 3600;
    filter.Q.value = 0.8;
    amp.gain.setValueAtTime(pitch === 38 ? 0.8 : 0.48, now);
    amp.gain.exponentialRampToValueAtTime(0.001, now + (pitch === 38 ? 0.22 : 0.11));
    noise.connect(filter); filter.connect(amp); amp.connect(output); stop(noise, 0.34); activeSources.add(noise); drumSources.push(noise);
    if (pitch === 38 || pitch === 39 || pitch === 45 || pitch === 47 || pitch === 50) {
      const body = ctx.createOscillator(); const bodyAmp = ctx.createGain();
      body.type = 'triangle'; body.frequency.setValueAtTime(pitch === 38 ? 185 : 115, now);
      bodyAmp.gain.setValueAtTime(pitch === 38 ? 0.28 : 0.16, now);
      bodyAmp.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      body.connect(bodyAmp); bodyAmp.connect(output); stop(body, 0.14); activeSources.add(body); drumSources.push(body);
    }
  }
  window.setTimeout(() => {
    try { output.disconnect(); } catch { /* already disconnected */ }
    for (const source of drumSources) activeSources.delete(source);
  }, 1200);
}
