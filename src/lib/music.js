export const INSTRUMENTS = [
  { id: 'lead-guitar', name: 'Lead Guitar', type: 'guitar', notation: 'tab', color: 'violet' },
  { id: 'riff-guitar', name: 'Riff Guitar', type: 'guitar', notation: 'tab', color: 'blue' },
  { id: 'bass', name: 'Bass', type: 'bass', notation: 'tab', color: 'orange' },
  { id: 'drums', name: 'Drums', type: 'drums', notation: 'drums', color: 'green' },
  { id: 'piano', name: 'Piano / Keys', type: 'keys', notation: 'staff', color: 'cyan' },
  { id: 'vocals', name: 'Vocals', type: 'audio', notation: 'lyrics', color: 'rose' }
];

export const GUITAR_TUNINGS = {
  'Standard E': [40, 45, 50, 55, 59, 64],
  'Eb Standard': [39, 44, 49, 54, 58, 63],
  'D Standard': [38, 43, 48, 53, 57, 62],
  'Drop D': [38, 45, 50, 55, 59, 64],
  'Drop C': [36, 43, 48, 53, 57, 62],
  'Drop B': [35, 42, 47, 52, 56, 61],
  'Open G': [38, 43, 50, 55, 59, 62]
};

export const BASS_TUNINGS = {
  'Standard Bass': [28, 33, 38, 43],
  'Eb Standard Bass': [27, 32, 37, 42],
  'Drop D Bass': [26, 33, 38, 43],
  'BEAD': [23, 28, 33, 38],
  '5-string Standard': [23, 28, 33, 38, 43]
};

export const TECHNIQUES = [
  ['normal', 'Normal'], ['bend', 'Bend'], ['bend-release', 'Bend & release'],
  ['pre-bend', 'Pre-bend'], ['vibrato', 'Vibrato'], ['slide-up', 'Slide up'],
  ['slide-down', 'Slide down'], ['hammer-on', 'Hammer-on'], ['pull-off', 'Pull-off'],
  ['palm-mute', 'Palm mute'], ['harmonic', 'Harmonic'], ['let-ring', 'Let ring']
];

export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const NOTE_TO_SEMITONE = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };

export function parseTuningText(text) {
  const tokens = String(text || '').trim().split(/[\s,]+/).filter(Boolean);
  if (tokens.length < 4 || tokens.length > 8) throw new Error('Enter between 4 and 8 strings, from lowest to highest.');
  const notes = tokens.map(token => {
    const match = token.match(/^([A-Ga-g])([#b♯♭]?)(-?\d+)$/);
    if (!match) throw new Error(`Invalid note name: ${token}. Use names such as E2, A2, D3, G3, B3, E4.`);
    const accidental = match[2].replace('♯', '#').replace('♭', 'b');
    const pitchClass = `${match[1].toUpperCase()}${accidental}`;
    const semitone = NOTE_TO_SEMITONE[pitchClass];
    const octave = Number(match[3]);
    const midi = (octave + 1) * 12 + semitone;
    if (!Number.isInteger(midi) || midi < 0 || midi > 127) throw new Error(`Note is outside MIDI range: ${token}.`);
    return midi;
  });
  if (notes.some((value, index) => index > 0 && value <= notes[index - 1])) throw new Error('Tuning notes must ascend from the lowest string to the highest string.');
  return notes;
}
export const DRUMS = [
  { midi: 36, label: 'Kick' }, { midi: 38, label: 'Snare' }, { midi: 42, label: 'Closed Hat' },
  { midi: 46, label: 'Open Hat' }, { midi: 49, label: 'Crash' }, { midi: 51, label: 'Ride' },
  { midi: 45, label: 'Low Tom' }, { midi: 47, label: 'Mid Tom' }, { midi: 50, label: 'High Tom' },
  { midi: 39, label: 'Clap' }, { midi: 54, label: 'Tambourine' }, { midi: 56, label: 'Cowbell' }
];

export function midiName(midi) {
  const value = Number(midi);
  if (!Number.isFinite(value)) return '—';
  return `${NOTE_NAMES[((value % 12) + 12) % 12]}${Math.floor(value / 12) - 1}`;
}

export function midiToFrequency(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function createId(prefix = 'id') {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`}`;
}

export function createTrack(instrumentId) {
  const instrument = INSTRUMENTS.find(item => item.id === instrumentId);
  if (!instrument) throw new Error(`Unknown instrument: ${instrumentId}`);
  return defaultTrack(instrument);
}

function defaultTrack(instrument) {
  const guitar = instrument.type === 'guitar';
  const bass = instrument.type === 'bass';
  return {
    id: createId('track'), instrumentId: instrument.id, name: instrument.name,
    notation: instrument.notation, tuningName: guitar ? 'Standard E' : bass ? 'Standard Bass' : undefined,
    tuning: guitar ? [...GUITAR_TUNINGS['Standard E']] : bass ? [28, 33, 38, 43] : undefined,
    muted: instrument.id === 'lead-guitar', solo: false, volume: 0.85, stemMuted: false, notesMuted: false,
    sound: guitar ? 'overdriven-guitar' : bass ? 'bass' : instrument.id === 'piano' ? 'piano' : instrument.id === 'drums' ? 'drums' : 'kit',
    audioMode: guitar ? 'electric' : bass ? 'electric' : undefined,
    effects: { gain: 0.9, acousticTail: 2.4, release: 0.42, reverb: 0.12 },
    pedals: [],
    events: [], audioAssetId: null, audioName: '', visible: true
  };
}

export function createSong(title = 'Untitled Song', artist = 'Unknown Artist') {
  const song = {
    id: createId('song'), title: title.trim() || 'Untitled Song', artist: artist.trim() || 'Unknown Artist',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    bpm: 120, timeSignature: '4/4', key: 'C', duration: 0, youtubeUrl: '', notes: '',
    chords: [], lyrics: '', tags: [], transpose: 0,
    tracks: INSTRUMENTS.map(defaultTrack)
  };
  return song;
}

export function createEvent(track, values = {}) {
  const index = track.events?.length || 0;
  const defaultMidi = track.instrumentId === 'bass' ? 40 : track.instrumentId === 'piano' ? 60 : track.instrumentId === 'drums' ? 36 : 64;
  return {
    id: createId('note'), startBeat: index * 0.5, durationBeats: 0.5,
    pitchMidi: defaultMidi, string: track.instrumentId === 'bass' ? 1 : 1,
    technique: 'normal', bendSemitones: 2, slideSemitones: 2, velocity: 0.85,
    label: track.instrumentId === 'drums' ? 'Kick' : '', confidence: null,
    ...values
  };
}

export function getTrackInfo(track) {
  return INSTRUMENTS.find(item => item.id === track.instrumentId) || INSTRUMENTS[0];
}

export function getFretForEvent(event, track) {
  if (!track.tuning || !event.pitchMidi) return null;
  const stringFromHigh = Math.max(1, Math.min(track.tuning.length, Number(event.string || 1)));
  const openMidi = track.tuning[track.tuning.length - stringFromHigh];
  return Number(event.pitchMidi) - openMidi;
}

export function findPositionForMidi(midi, tuning, preferredString = 1) {
  if (!tuning?.length) return { string: 1, fret: 0 };
  const candidates = [];
  for (let stringIndex = 0; stringIndex < tuning.length; stringIndex += 1) {
    const fret = midi - tuning[stringIndex];
    if (fret >= 0 && fret <= 24) {
      const string = tuning.length - stringIndex;
      candidates.push({ string, fret, score: Math.abs(string - preferredString) * 1.8 + Math.abs(fret - 7) * 0.08 });
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || { string: preferredString, fret: Math.max(0, midi - tuning[0]) };
}

export function transposeChordName(name, semitones) {
  const map = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const shiftPart = (part) => {
    const match = String(part).match(/^([A-G])([#b]?)(.*)$/);
    if (!match) return part;
    const normalized = `${match[1]}${match[2]}`.replace('Db', 'C#').replace('D#', 'Eb').replace('Gb', 'F#').replace('G#', 'Ab');
    const source = map.indexOf(normalized);
    if (source < 0) return part;
    const target = (source + Number(semitones) % 12 + 12) % 12;
    return `${map[target]}${match[3]}`;
  };
  return String(name).split('/').map(shiftPart).join('/');
}

export function secondsToBeats(seconds, bpm) {
  return seconds * Number(bpm || 120) / 60;
}

export function beatsToSeconds(beats, bpm) {
  return beats * 60 / Number(bpm || 120);
}
