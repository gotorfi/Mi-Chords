import * as Tone from 'tone';

let masterBus = null;
let masterLimiter = null;
let requestedMasterVolume = 0.95;
const activeSources = new Set();
const previewSources = new Set();
let previewSequence = 0;
const MASTER_PRE_GAIN = 1.55;
const samplePromises = new Map();
const loadedSamples = new Map();
const loadedDrumSamples = new Map();
const trackBuses = new Map();

const SAMPLE_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const SOUND_FOLDERS = {
  piano: 'piano', synth: null, bass: 'bass', kit: null, drums: 'drums',
  acoustic: 'acoustic-guitar', 'acoustic-guitar': 'acoustic-guitar',
  clean: 'electric-guitar', electric: 'electric-guitar', 'electric-guitar': 'electric-guitar',
  overdrive: 'overdriven-guitar', 'overdriven-guitar': 'overdriven-guitar'
};
const DRUM_SAMPLES = {
  35: ['kick-01.wav'], 36: ['kick-01.wav'],
  38: ['snare-01.wav', 'snare-02.wav', 'snare-03.wav'],
  39: ['snare-02.wav', 'snare-03.wav'],
  42: ['hihat-closed.wav'], 44: ['hihat-closed.wav'], 46: ['hihat-open.wav'],
  49: ['crash-01.wav', 'crash-02.wav'], 51: ['ride-01.wav', 'ride-02.wav'],
  54: ['splash-01.wav', 'splash-02.wav'], 55: ['splash-01.wav', 'splash-02.wav'],
  56: ['ride-01.wav', 'ride-02.wav'], 57: ['crash-01.wav', 'crash-02.wav'],
  45: ['tom-01.wav'], 47: ['tom-02.wav'], 50: ['tom-03.wav']
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function ensureMasterBus() {
  if (!masterBus) {
    masterBus = new Tone.Gain(requestedMasterVolume * MASTER_PRE_GAIN);
    masterLimiter = new Tone.Limiter(-1);
    masterBus.connect(masterLimiter);
    masterLimiter.toDestination();
  }
  return masterBus;
}

async function startAudio() {
  ensureMasterBus();
  if (Tone.getContext().state !== 'running') await Tone.start();
}

function soundsBase() {
  const configured = import.meta.env.VITE_SOUNDS_BASE_URL;
  const base = configured || `${import.meta.env.BASE_URL || '/'}SOUNDS/`;
  return `${base.replace(/\/+$/, '')}/`;
}

function noteFilename(midi) {
  const note = SAMPLE_NOTES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

function pitchCandidates(midi) {
  const result = [midi];
  for (let octave = 1; octave <= 3; octave += 1) {
    if (midi - octave * 12 >= 0) result.push(midi - octave * 12);
    if (midi + octave * 12 <= 127) result.push(midi + octave * 12);
  }
  return result;
}

async function decodeUrl(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Sound sample not found: ${url}`);
  const data = await response.arrayBuffer();
  return Tone.getContext().rawContext.decodeAudioData(data.slice(0));
}

async function loadPitchedSample(folder, midi) {
  const key = `pitch:${folder}:${midi}`;
  if (samplePromises.has(key)) return samplePromises.get(key);
  const task = (async () => {
    for (const candidate of pitchCandidates(midi)) {
      try {
        const buffer = await decodeUrl(`${soundsBase()}${folder}/${noteFilename(candidate)}.mp3`);
        const result = { buffer, sourceMidi: candidate };
        loadedSamples.set(key, result);
        return result;
      } catch {
        continue;
      }
    }
    loadedSamples.set(key, null);
    return null;
  })();
  samplePromises.set(key, task);
  return task;
}

async function loadDrumSample(filename) {
  const key = `drum:${filename}`;
  if (samplePromises.has(key)) return samplePromises.get(key);
  const task = decodeUrl(`${soundsBase()}drums/${filename}`).then(buffer => {
    loadedDrumSamples.set(filename, buffer);
    return buffer;
  }).catch(() => {
    loadedDrumSamples.set(filename, null);
    return null;
  });
  samplePromises.set(key, task);
  return task;
}

function getPedals(track) {
  const stored = Array.isArray(track.pedals) ? track.pedals : Array.isArray(track.plugins) ? track.plugins : [];
  return stored.slice(0, 3).map(pedal => {
    if (pedal?.type === 'drive' && pedal.params?.tone == null) {
      return { ...pedal, params: { ...(pedal.params || {}), drive: 0.93, tone: 0.58, output: 1.08, mix: 1 } };
    }
    return pedal;
  });
}

function makePedalNodes(pedal) {
  if (!pedal?.enabled) return [];
  const params = pedal.params || {};
  const type = pedal.type === 'overdrive' ? 'drive' : pedal.type;
  switch (type) {
    case 'drive': {
      const inputFilter = new Tone.Filter(85, 'highpass');
      const preEq = new Tone.EQ3(-2, 1.5, 1.5);
      const distortion = new Tone.Distortion(clamp(params.drive ?? 0.93, 0, 1));
      const secondStage = new Tone.Distortion(0.56);
      try { distortion.oversample = '4x'; secondStage.oversample = '4x'; } catch { /* oversampling is optional */ }
      distortion.wet.value = clamp(params.mix ?? 1, 0, 1);
      secondStage.wet.value = 0.82;
      const postEq = new Tone.EQ3(
        clamp(params.low ?? 1.2, -12, 12),
        clamp(params.mid ?? -3.2, -12, 12),
        clamp(params.high ?? 1.8, -12, 12)
      );
      const cabinet = new Tone.Filter(clamp(3400 + clamp(params.tone ?? 0.58, 0, 1) * 3000, 2800, 6900), 'lowpass');
      const compressor = new Tone.Compressor(-25, 5.2);
      const output = new Tone.Gain(clamp(params.output ?? 1.08, 0, 1.8));
      return [inputFilter, preEq, distortion, secondStage, postEq, cabinet, compressor, output];
    }
    case 'delay': {
      if (params.mode === 'lengthen') {
        const reverb = new Tone.Reverb({ decay: clamp(params.decay ?? 1.8, 0.3, 8), preDelay: 0.008 });
        reverb.wet.value = clamp(params.mix ?? 0.3, 0, 0.9);
        return [reverb];
      }
      const delay = new Tone.FeedbackDelay(clamp(params.time ?? 0.28, 0.04, 1.5), clamp(params.feedback ?? 0.28, 0, 0.78));
      delay.wet.value = clamp(params.mix ?? 0.24, 0, 0.85);
      return [delay];
    }
    case 'reverb': {
      const reverb = new Tone.Reverb({ decay: clamp(params.decay ?? 1.7, 0.3, 6), preDelay: 0.015 });
      reverb.wet.value = clamp(params.mix ?? 0.2, 0, 0.85);
      return [reverb];
    }
    case 'chorus': {
      const chorus = new Tone.Chorus(clamp(params.rate ?? 0.8, 0.1, 5), 2.5, clamp(params.depth ?? 0.45, 0, 1));
      chorus.wet.value = clamp(params.mix ?? 0.22, 0, 0.8);
      chorus.start();
      return [chorus];
    }
    case 'tremolo': {
      const tremolo = new Tone.Tremolo(clamp(params.rate ?? 4.5, 0.2, 12), clamp(params.depth ?? 0.35, 0, 1));
      tremolo.start();
      return [tremolo];
    }
    case 'wah': {
      const wah = new Tone.AutoWah(
        clamp(params.frequency ?? 950, 250, 2600),
        clamp(params.octaves ?? 3, 1, 6),
        clamp(params.sensitivity ?? -28, -40, 0)
      );
      wah.Q.value = clamp(params.resonance ?? 5, 0.5, 14);
      wah.wet.value = clamp(params.mix ?? 0.85, 0, 1);
      return [wah];
    }
    case 'compressor':
      return [new Tone.Compressor(clamp(params.threshold ?? -18, -50, 0), clamp(params.ratio ?? 3, 1, 16))];
    case 'eq':
      return [new Tone.EQ3(clamp(params.low ?? 0, -12, 12), clamp(params.mid ?? 0, -12, 12), clamp(params.high ?? 0, -12, 12))];
    default:
      return [];
  }
}

function disposeTrackBus(bus) {
  if (!bus) return;
  for (const node of [...bus.nodes].reverse()) {
    try { node.dispose(); } catch { /* a node may already be disposed */ }
  }
}

function getTrackBus(track) {
  ensureMasterBus();
  const trackId = track.id || `${track.instrumentId || 'track'}:${track.sound || 'default'}`;
  const isGuitar = String(track.instrumentId || '').includes('guitar');
  const isElectric = isGuitar && !['acoustic', 'acoustic-guitar'].includes(track.sound);
  const pedals = isElectric ? getPedals(track) : [];
  const effects = track.effects || {};
  const signature = JSON.stringify({
    pedals,
    volume: track.volume ?? 0.85,
    pan: effects.pan ?? 0,
    pianoReverb: track.instrumentId === 'piano' ? [effects.reverb ?? 0.12, effects.release ?? 0.42] : null
  });
  const cached = trackBuses.get(trackId);
  if (cached?.signature === signature) return cached;
  if (cached) disposeTrackBus(cached);

  const input = new Tone.Gain(1);
  const nodes = [input];
  let tail = input;
  const ready = [];
  const chainPedals = pedals.filter(pedal => pedal?.enabled).slice(0, 3);

  if (track.instrumentId === 'piano' && clamp(effects.reverb ?? 0.12, 0, 0.85) > 0.005) {
    const pianoReverb = new Tone.Reverb({ decay: clamp(effects.release ?? 1.5, 0.7, 4), preDelay: 0.02 });
    pianoReverb.wet.value = clamp(effects.reverb ?? 0.12, 0, 0.85);
    tail.connect(pianoReverb);
    tail = pianoReverb;
    nodes.push(pianoReverb);
    ready.push(pianoReverb.ready);
  }

  for (const pedal of chainPedals) {
    const pedalNodes = makePedalNodes(pedal);
    for (const node of pedalNodes) {
      tail.connect(node);
      tail = node;
      nodes.push(node);
      if (node.ready && typeof node.ready.then === 'function') ready.push(node.ready);
    }
  }

  const panner = new Tone.Panner(clamp(effects.pan ?? 0, -1, 1));
  const trackGain = new Tone.Gain(clamp(track.volume ?? 0.85, 0, 1.5) * 1.18);
  tail.connect(panner);
  panner.connect(trackGain);
  trackGain.connect(masterBus);
  nodes.push(panner, trackGain);

  const bus = { id: trackId, signature, input, output: trackGain, nodes, ready: Promise.all(ready), prepared: false };
  trackBuses.set(trackId, bus);
  return bus;
}

export async function prepareTracks(tracks = []) {
  await startAudio();
  const jobs = [];
  const buses = [];
  for (const track of tracks) {
    if (track.instrumentId === 'vocals' || track.instrumentId === 'audio') continue;
    if (track.instrumentId === 'drums') {
      const filenames = new Set();
      for (const event of track.events || []) {
        const names = DRUM_SAMPLES[Number(event.pitchMidi)] || DRUM_SAMPLES[38];
        names.forEach(filename => filenames.add(filename));
      }
      jobs.push(...[...filenames].map(loadDrumSample));
      continue;
    }
    const bus = getTrackBus(track);
    buses.push(bus);
    const folder = Object.prototype.hasOwnProperty.call(SOUND_FOLDERS, track.sound) ? SOUND_FOLDERS[track.sound] : SOUND_FOLDERS.electric;
    if (!folder) continue;
    const pitches = new Set((track.events || []).filter(event => event.pitchMidi != null).map(event => Number(event.pitchMidi)));
    for (const midi of pitches) jobs.push(loadPitchedSample(folder, midi));
  }
  await Promise.all([...jobs, ...buses.map(bus => bus.ready)]);
  buses.forEach(bus => { bus.prepared = true; });
}

export function stopPreviewNotes() {
  const stopAt = Tone.now() + 0.008;
  for (const source of previewSources) {
    try { source.stop(stopAt); } catch { /* source may already be stopping */ }
  }
  previewSources.clear();
}

export function setMasterVolume(value) {
  requestedMasterVolume = clamp(value, 0, 1);
  if (masterBus) masterBus.gain.rampTo(requestedMasterVolume * MASTER_PRE_GAIN, 0.025);
}

function schedulePitchArticulation(source, technique, baseRate, midi, duration, bendSemitones, slideSemitones, time) {
  const rate = source.playbackRate;
  const safeDuration = clamp(duration, 0.04, 20);
  const bend = clamp(bendSemitones || 2, 0.5, 4);
  const slide = clamp(slideSemitones || 2, 1, 12);
  const bendRatio = Math.pow(2, bend / 12);
  rate.setValueAtTime(baseRate, time);

  if (technique === 'bend') {
    rate.linearRampToValueAtTime(baseRate * bendRatio, time + safeDuration * 0.55);
  } else if (technique === 'bend-release') {
    rate.linearRampToValueAtTime(baseRate * bendRatio, time + safeDuration * 0.52);
    rate.linearRampToValueAtTime(baseRate, time + safeDuration * 0.92);
  } else if (technique === 'pre-bend') {
    rate.setValueAtTime(baseRate * bendRatio, time);
    rate.linearRampToValueAtTime(baseRate, time + safeDuration * 0.88);
  } else if (technique === 'slide-up' || technique === 'slide-down') {
    const startRate = baseRate * Math.pow(2, (technique === 'slide-up' ? -slide : slide) / 12);
    rate.setValueAtTime(startRate, time);
    rate.linearRampToValueAtTime(baseRate, time + Math.min(0.35, safeDuration * 0.65));
  } else if (technique === 'vibrato') {
    const vibratoStart = time + Math.min(0.08, safeDuration * 0.2);
    const step = 0.025;
    for (let offset = 0; offset < safeDuration * 0.9; offset += step) {
      const vibrato = Math.sin(offset * Math.PI * 2 * 5.2) * 0.16;
      rate.setValueAtTime(baseRate * Math.pow(2, vibrato / 12), vibratoStart + offset);
    }
  }
}

function resolveNoteSetup(options) {
  const {
    midi, duration = null, velocity = 0.9, sound = 'overdriven-guitar', audioMode = 'electric',
    instrumentId = 'lead-guitar', trackId, technique = 'normal', bendSemitones = 2,
    slideSemitones = 2, effects = {}, pedals = [], plugins = [], volume = 0.85, time, preview = false
  } = options;
  const folder = Object.prototype.hasOwnProperty.call(SOUND_FOLDERS, sound)
    ? SOUND_FOLDERS[sound]
    : (audioMode === 'acoustic' ? 'acoustic-guitar' : 'electric-guitar');
  const assignedPedals = Array.isArray(pedals) && pedals.length ? pedals : Array.isArray(plugins) ? plugins : [];
  const track = { id: trackId, instrumentId, sound, effects, pedals: assignedPedals, volume };
  const bus = getTrackBus(track);
  const sampleKey = folder ? `pitch:${folder}:${Number(midi)}` : null;
  return { midi: Number(midi), duration, velocity, folder, track, bus, sampleKey, technique, bendSemitones, slideSemitones, effects, time, preview };
}

function startResolvedNote(setup, sample) {
  const { midi, duration, velocity, folder, bus, technique, bendSemitones, slideSemitones, effects, time, preview } = setup;
  const startAt = Number.isFinite(time) ? time : Tone.now() + 0.012;
  const velocityValue = clamp(velocity, 0.03, 1);
  const articulationGain = technique === 'hammer-on' || technique === 'pull-off' ? 0.82 : technique === 'harmonic' ? 0.78 : 1;
  const gainValue = clamp(effects.gain ?? 1.25, 0, 1.8) * 1.45 * Math.sqrt(velocityValue) * articulationGain;
  const isAcoustic = setup.track.sound === 'acoustic-guitar' || setup.track.sound === 'acoustic';
  const release = technique === 'palm-mute' ? 0.018 : isAcoustic ? 0.5 : clamp(effects.release ?? 0.5, 0.04, 2.5) * 0.5;
  const attack = technique === 'hammer-on' ? 0.012 : technique === 'pull-off' ? 0.003 : 0.004;

  if (sample?.buffer) {
    const source = new Tone.ToneBufferSource(sample.buffer);
    const noteGain = new Tone.Gain(gainValue);
    const baseRate = Math.pow(2, (midi - sample.sourceMidi) / 12);
    const naturalLength = sample.buffer.duration || 3;
    const requestedLength = duration != null && Number.isFinite(Number(duration)) ? clamp(duration, 0.04, 20) : naturalLength;
    const finalLength = Math.min(naturalLength, technique === 'palm-mute' ? Math.min(requestedLength, 0.13) : requestedLength);
    source.fadeIn = attack;
    source.fadeOut = duration == null
      ? Math.min(0.5, Math.max(0.025, finalLength * 0.2))
      : Math.min(0.06, Math.max(0.012, finalLength * 0.18));
    source.connect(noteGain);
    noteGain.connect(bus.input);
    schedulePitchArticulation(source, technique, baseRate, midi, finalLength, bendSemitones, slideSemitones, startAt);
    source.onended = () => {
      activeSources.delete(source);
      previewSources.delete(source);
      try { source.dispose(); } catch { /* already disposed */ }
      try { noteGain.dispose(); } catch { /* already disposed */ }
    };
    activeSources.add(source);
    if (preview) previewSources.add(source);
    source.start(startAt);
    source.stop(startAt + finalLength);
    return;
  }

  const synth = new Tone.Synth({
    oscillator: { type: 'sawtooth' },
    envelope: { attack, decay: 0.16, sustain: 0.48, release: Math.max(0.06, release) }
  });
  synth.connect(bus.input);
  const synthLength = duration != null && Number.isFinite(Number(duration)) ? clamp(duration, 0.04, 20) : 3;
  synth.triggerAttackRelease(Tone.Frequency(midi, 'midi'), synthLength, startAt, gainValue);
  const cleanupDelay = Math.max(0, startAt - Tone.now()) + synthLength + release + 0.5;
  window.setTimeout(() => { try { synth.dispose(); } catch { /* already disposed */ } }, Math.ceil(cleanupDelay * 1000));
}

async function playMidiNoteAsync(options, previewToken = null) {
  await startAudio();
  const setup = resolveNoteSetup(options);
  await setup.bus.ready;
  const sample = setup.folder ? await loadPitchedSample(setup.folder, setup.midi) : null;
  if (setup.preview && previewToken !== previewSequence) return;
  setup.bus.prepared = true;
  startResolvedNote(setup, sample);
}

export function playMidiNote(options) {
  const setup = resolveNoteSetup(options);
  const previewToken = setup.preview ? ++previewSequence : null;
  if (setup.preview) stopPreviewNotes();
  const cachedSampleReady = !setup.folder || loadedSamples.has(setup.sampleKey);
  if (setup.bus.prepared && cachedSampleReady && Tone.getContext().state === 'running') {
    startResolvedNote(setup, setup.folder ? loadedSamples.get(setup.sampleKey) : null);
    return Promise.resolve();
  }
  return playMidiNoteAsync(options, previewToken);
}

export function prepareTransport(bpm) {
  const transport = Tone.getTransport();
  transport.stop();
  transport.cancel(0);
  transport.bpm.value = clamp(bpm, 30, 300);
  transport.loop = false;
}

export function scheduleTransportEvent(eventTime, callback) {
  return Tone.getTransport().scheduleOnce(callback, Math.max(0, Number(eventTime) || 0));
}

export function startTransport(offset = 0) {
  Tone.getTransport().start('+0.05', Math.max(0, Number(offset) || 0));
}

export function getTransportPosition() {
  return Tone.getTransport().seconds;
}

export function stopAllNotes() {
  previewSequence += 1;
  const transport = Tone.getTransport();
  transport.stop();
  transport.cancel(0);
  const now = Tone.now();
  for (const source of activeSources) {
    try { source.stop(now); } catch { /* source may have already stopped */ }
  }
  activeSources.clear();
  previewSources.clear();
}

export async function decodeAudioFile(file) {
  await startAudio();
  return Tone.getContext().rawContext.decodeAudioData(await file.arrayBuffer());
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

function startDrumBuffer(buffer, velocity, volume, time) {
  const startAt = Number.isFinite(time) ? time : Tone.now() + 0.012;
  const source = new Tone.ToneBufferSource(buffer);
  const output = new Tone.Gain(clamp(velocity, 0, 1) * clamp(volume, 0, 1.5) * 1.65);
  source.connect(output);
  output.connect(masterBus);
  source.onended = () => {
    activeSources.delete(source);
    try { source.dispose(); } catch { /* already disposed */ }
    try { output.dispose(); } catch { /* already disposed */ }
  };
  activeSources.add(source);
  source.start(startAt);
}

async function playDrumHitAsync(midi, velocity, volume, time) {
  await startAudio();
  const candidates = DRUM_SAMPLES[Number(midi)] || DRUM_SAMPLES[38];
  const filename = candidates[Math.floor(Math.random() * candidates.length)];
  const buffer = await loadDrumSample(filename);
  if (buffer) {
    startDrumBuffer(buffer, velocity, volume, time);
    return;
  }
  const kick = new Tone.MembraneSynth().connect(masterBus);
  kick.triggerAttackRelease(Number(midi) === 36 ? 'C2' : 'G2', 0.22, Number.isFinite(time) ? time : Tone.now() + 0.012, clamp(velocity * volume, 0, 1));
  window.setTimeout(() => { try { kick.dispose(); } catch { /* already disposed */ } }, 500);
}

export function playDrumHit(midi, velocity = 0.9, volume = 0.85, time) {
  const candidates = DRUM_SAMPLES[Number(midi)] || DRUM_SAMPLES[38];
  const filename = candidates[Math.floor(Math.random() * candidates.length)];
  if (loadedDrumSamples.has(filename) && masterBus && Tone.getContext().state === 'running') {
    const buffer = loadedDrumSamples.get(filename);
    if (buffer) startDrumBuffer(buffer, velocity, volume, time);
    else playDrumHitAsync(midi, velocity, volume, time);
    return;
  }
  return playDrumHitAsync(midi, velocity, volume, time);
}
