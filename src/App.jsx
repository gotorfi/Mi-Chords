import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowLeft, AudioLines, AudioWaveform, BookOpen,
  Check, ChevronRight, CircleHelp, Download, FileText, FileUp, Library,
  LoaderCircle, Moon, Music2, Pause, Play, Plus, Radio, RefreshCw, Save, Search,
  Settings2, SlidersHorizontal, Sparkles, Sun, Trash2, Upload, Volume1, Volume2, VolumeX, X, Youtube
} from 'lucide-react';
import {
  createEvent, createId, createSong, createTrack, findPositionForMidi, getFretForEvent, getTrackInfo,
  BASS_TUNINGS, GUITAR_TUNINGS, INSTRUMENTS, midiName, TECHNIQUES, transposeChordName,
  beatsToSeconds, parseTuningText, secondsToBeats
} from './lib/music';
import {
  buildStaticLibrary, deleteSong, exportSong, getAsset, importSongArchive,
  listSongs, removeAsset, saveImportedAudioToTrack, saveSong
} from './lib/storage';
import { getTransportPosition, playDrumHit, playMidiNote, prepareTracks, prepareTransport, scheduleTransportEvent, setMasterVolume, startTransport, stopAllNotes, toAnalysisWav } from './lib/audio';

const initialApi = import.meta.env.VITE_API_BASE_URL || localStorage.getItem('mi-chords-api-url') || '';

function cx(...values) { return values.filter(Boolean).join(' '); }
function fmtTime(value) {
  const seconds = Math.max(0, Math.floor(value || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function youtubeId(url) {
  const match = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/))([\w-]{11})/);
  return match?.[1] || null;
}
function downloadFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('mi-chords-theme') || 'dark');
  const [songs, setSongs] = useState([]);
  const [publicProjects, setPublicProjects] = useState([]);
  const [song, setSong] = useState(null);
  const [view, setView] = useState('library');
  const [activeTab, setActiveTab] = useState('track');
  const [selectedTrackId, setSelectedTrackId] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [search, setSearch] = useState('');
  const [showNewSong, setShowNewSong] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newArtist, setNewArtist] = useState('');
  const [apiUrl, setApiUrl] = useState(initialApi);
  const [apiState, setApiState] = useState('unknown');
  const [audioUrls, setAudioUrls] = useState({});
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [preparingAudio, setPreparingAudio] = useState(false);
  const [youtubeDuration, setYoutubeDuration] = useState(0);
  const [masterVolume, setMasterVolumeState] = useState(0.95);
  const [notesMuted, setNotesMuted] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [analysisMessage, setAnalysisMessage] = useState('');
  const [analysisMode, setAnalysisMode] = useState('append');
  const [staticLoading, setStaticLoading] = useState('');
  const fileImportRef = useRef(null);
  const audioImportRef = useRef(null);
  const timerRef = useRef(null);
  const audioInstancesRef = useRef({});
  const videoRef = useRef(null);
  const youtubePlayerRef = useRef(null);
  const youtubeMutedRef = useRef(false);
  const playbackRunRef = useRef(0);
  const playbackPreparingRef = useRef(false);
  const playheadRef = useRef(0);
  const playingRef = useRef(false);
  const playbackFlagsRef = useRef({ song: null, notesMuted: false });
  const auditionEventRef = useRef(null);

  const selectedTrack = song?.tracks?.find(track => track.id === selectedTrackId) || song?.tracks?.[0] || null;
  const selectedEvent = selectedTrack?.events?.find(event => event.id === selectedEventId) || null;
  const durationSeconds = useMemo(() => {
    if (!song) return 0;
    const noteEnd = Math.max(0, ...song.tracks.flatMap(track => (track.events || []).map(event => {
      const isStringTrack = String(track.instrumentId || '').includes('guitar') || track.instrumentId === 'bass';
      const endBeat = isStringTrack ? Number(event.startBeat || 0) : Number(event.startBeat || 0) + Number(event.durationBeats || 0.5);
      return beatsToSeconds(endBeat, song.bpm) + (isStringTrack ? 3 : 0);
    })));
    const audioEnd = Math.max(0, ...song.tracks.map(track => Number(track.audioDuration || 0)));
    return Math.max(song.duration || 0, noteEnd, audioEnd, youtubeDuration, 1);
  }, [song, youtubeDuration]);
  const durationRef = useRef(durationSeconds);
  durationRef.current = durationSeconds;
  playingRef.current = playing;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('mi-chords-theme', theme);
  }, [theme]);

  useEffect(() => {
    let alive = true;
    Promise.all([listSongs(), buildStaticLibrary()]).then(([local, catalog]) => {
      if (alive) { setSongs(local); setPublicProjects(catalog); }
    }).catch(() => setNotice('Could not open the local music library.'));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!song) { setAudioUrls({}); return undefined; }
    let alive = true;
    const created = {};
    Promise.all(song.tracks.map(async track => {
      if (!track.audioAssetId) return;
      const asset = await getAsset(track.audioAssetId);
      if (asset?.blob) created[track.id] = URL.createObjectURL(asset.blob);
    })).then(() => { if (alive) setAudioUrls(created); });
    return () => {
      alive = false;
      Object.values(created).forEach(url => URL.revokeObjectURL(url));
    };
  }, [song?.id, song?.tracks?.map(track => `${track.id}:${track.audioAssetId}`).join('|')]);

  useEffect(() => {
    const videoId = youtubeId(song?.youtubeUrl);
    if (!videoId || view !== 'editor') {
      if (!videoId) setYoutubeDuration(0);
      return undefined;
    }
    let cancelled = false;
    const initializePlayer = () => {
      if (cancelled || !videoRef.current || !window.YT?.Player) return;
      if (youtubePlayerRef.current?.loadVideoById) {
        youtubePlayerRef.current.loadVideoById(videoId);
        return;
      }
      youtubePlayerRef.current = new window.YT.Player(videoRef.current, {
        events: {
          onReady: event => {
            if (cancelled) return;
            const duration = Number(event.target.getDuration?.() || 0);
            if (duration > 0) setYoutubeDuration(duration);
            if (youtubeMutedRef.current) event.target.mute?.();
          },
          onStateChange: event => {
            const duration = Number(event.target.getDuration?.() || 0);
            if (duration > 0) setYoutubeDuration(duration);
          }
        }
      });
    };
    if (window.YT?.Player) initializePlayer();
    else {
      let script = document.querySelector('script[data-mi-chords-youtube-api]');
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.dataset.miChordsYoutubeApi = 'true';
        document.head.appendChild(script);
      }
      const previousCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = (...args) => {
        previousCallback?.(...args);
        initializePlayer();
      };
    }
    return () => { cancelled = true; };
  }, [song?.youtubeUrl, view]);

  useEffect(() => {
    Object.entries(audioUrls).forEach(([trackId, url]) => {
      const current = audioInstancesRef.current[trackId];
      if (current?.src !== url) {
        current?.pause();
        const audio = new Audio(url);
        audio.preload = 'metadata';
        audioInstancesRef.current[trackId] = audio;
      }
    });
    Object.keys(audioInstancesRef.current).forEach(trackId => {
      if (!audioUrls[trackId]) {
        audioInstancesRef.current[trackId]?.pause();
        delete audioInstancesRef.current[trackId];
      }
    });
  }, [audioUrls]);

  useEffect(() => {
    if (!song) return;
    const soloTracks = song.tracks.filter(track => track.solo && !track.muted);
    song.tracks.forEach(track => {
      const audio = audioInstancesRef.current[track.id];
      if (!audio) return;
      const shouldPlay = playing && !track.muted && !track.stemMuted && (!soloTracks.length || track.solo);
      audio.volume = Math.max(0, Math.min(1, (track.volume ?? 0.85) * masterVolume));
      if (!shouldPlay && !audio.paused) audio.pause();
      if (shouldPlay && audio.paused) {
        try { audio.currentTime = playheadRef.current; } catch { /* metadata may not be ready */ }
        audio.play().catch(() => {});
      }
    });
  }, [song?.tracks?.map(track => `${track.id}:${track.muted}:${track.solo}:${track.stemMuted}:${track.volume}`).join('|'), playing, masterVolume, audioUrls]);
  useEffect(() => {
    setMasterVolume(masterVolume);
  }, [masterVolume]);

  useEffect(() => () => {
    stopPlayback();
    Object.values(audioInstancesRef.current).forEach(audio => audio.pause());
  }, []);

  useEffect(() => {
    const goLibrary = () => { stopPlayback(); setView('library'); };
    const chooseTrack = (event) => { setSelectedTrackId(event.detail); setSelectedEventId(null); };
    window.addEventListener('mi-chords-library', goLibrary);
    window.addEventListener('mi-chords-select-track', chooseTrack);
    return () => {
      window.removeEventListener('mi-chords-library', goLibrary);
      window.removeEventListener('mi-chords-select-track', chooseTrack);
    };
  }, []);

  const refreshSongs = useCallback(async () => setSongs(await listSongs()), []);

  const persist = useCallback(async nextSong => {
    const saved = await saveSong(nextSong);
    setSong(saved);
    setSongs(current => [saved, ...current.filter(row => row.id !== saved.id)].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)));
    return saved;
  }, []);

  const patchSong = useCallback((patch) => {
    if (!song) return;
    const next = { ...song, ...patch, updatedAt: new Date().toISOString() };
    setSong(next);
    saveSong(next).then(saved => setSongs(current => [saved, ...current.filter(row => row.id !== saved.id)])).catch(() => setNotice('Could not save this change.'));
  }, [song]);

  const patchTrack = useCallback((trackId, patch) => {
    if (!song) return;
    const tracks = song.tracks.map(track => track.id === trackId ? { ...track, ...patch } : track);
    patchSong({ tracks });
  }, [song, patchSong]);

  const patchEvent = useCallback((trackId, eventId, patch) => {
    if (!song) return;
    const tracks = song.tracks.map(track => track.id === trackId ? {
      ...track, events: track.events.map(event => event.id === eventId ? { ...event, ...patch } : event)
    } : track);
    patchSong({ tracks });
  }, [song, patchSong]);

  const openSong = useCallback((item) => {
    setSong(item);
    setSelectedTrackId(item.tracks?.[0]?.id || null);
    setSelectedEventId(null);
    setActiveTab('track');
    setView('editor');
    setPlayhead(0);
  }, []);

  const createNewSong = async () => {
    const fresh = createSong(newTitle, newArtist);
    const saved = await persist(fresh);
    setShowNewSong(false);
    setNewTitle(''); setNewArtist('');
    openSong(saved);
  };

  const removeSong = async (item) => {
    if (!window.confirm(`Delete “${item.title}” from this browser? Export a backup first if you need it.`)) return;
    await deleteSong(item.id);
    setSongs(current => current.filter(row => row.id !== item.id));
    if (song?.id === item.id) { setSong(null); setView('library'); }
  };

  const importProject = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const imported = await importSongArchive(file);
      await refreshSongs();
      openSong(imported);
      setNotice('Project imported into this browser.');
    } catch (error) {
      setNotice(error.message || 'Project could not be imported.');
    } finally { setBusy(false); }
  };

  const attachAudio = async (file, trackId) => {
    if (!file || !song) return;
    try {
      const updated = await saveImportedAudioToTrack(file, song, trackId);
      let duration = 0;
      const probeUrl = URL.createObjectURL(file);
      const probe = new Audio(probeUrl);
      duration = await new Promise(resolve => {
        const done = value => { URL.revokeObjectURL(probeUrl); resolve(Number.isFinite(value) ? value : 0); };
        probe.onloadedmetadata = () => done(probe.duration);
        probe.onerror = () => done(0);
        window.setTimeout(() => done(0), 8000);
      });
      let finalSaved = updated;
      if (duration > 0) {
        const withDuration = { ...updated, duration: Math.max(updated.duration || 0, duration), tracks: updated.tracks.map(item => item.id === trackId ? { ...item, audioDuration: duration } : item) };
        finalSaved = await saveSong(withDuration);
      }
      setSong(finalSaved);
      setSongs(current => [finalSaved, ...current.filter(row => row.id !== finalSaved.id)]);
      setNotice(`${file.name} added to ${updated.tracks.find(track => track.id === trackId)?.name}.`);
    } catch (error) { setNotice(error.message || 'Audio import failed.'); }
  };

  const addEvent = (overrides = {}) => {
    if (!selectedTrack) return;
    const event = createEvent(selectedTrack, overrides);
    patchTrack(selectedTrack.id, { events: [...selectedTrack.events, event].sort((a, b) => a.startBeat - b.startBeat) });
    setSelectedEventId(event.id);
  };

  const addTrack = (instrumentId) => {
    if (!song) return;
    const count = song.tracks.filter(item => item.instrumentId === instrumentId).length;
    const template = createTrack(instrumentId);
    const next = { ...template, name: count ? `${template.name} ${count + 1}` : template.name };
    patchSong({ tracks: [...song.tracks, next] });
    setSelectedTrackId(next.id); setSelectedEventId(null); setActiveTab('track');
  };

  const removeTrack = async (trackId) => {
    if (!song || song.tracks.length <= 1) { setNotice('A project must keep at least one track.'); return; }
    const target = song.tracks.find(item => item.id === trackId);
    if (!window.confirm(`Remove “${target?.name || 'track'}” and its local audio stem from this project?`)) return;
    const remaining = song.tracks.filter(item => item.id !== trackId);
    if (target?.audioAssetId) await removeAsset(target.audioAssetId);
    patchSong({ tracks: remaining });
    setSelectedTrackId(remaining[0]?.id || null); setSelectedEventId(null);
  };

  const deleteSelectedEvent = useCallback(() => {
    if (!selectedTrack || !selectedEvent) return;
    patchTrack(selectedTrack.id, { events: selectedTrack.events.filter(event => event.id !== selectedEvent.id) });
    setSelectedEventId(null);
  }, [selectedTrack, selectedEvent, patchTrack]);

  const auditionEvent = (track, event, scheduledTime, automaticDuration = null, preview = false) => {
    if (track.instrumentId === 'vocals' || notesMuted) return;
    if (track.instrumentId === 'drums') {
      playDrumHit(event.pitchMidi || 36, event.velocity || 0.9, track.volume ?? 0.85, scheduledTime);
      return;
    }
    const isStringTrack = String(track.instrumentId || '').includes('guitar') || track.instrumentId === 'bass';
    playMidiNote({
      midi: event.pitchMidi || 60,
      duration: isStringTrack ? automaticDuration : beatsToSeconds(event.durationBeats || 0.5, song?.bpm || 120),
      velocity: event.velocity || 0.9,
      sound: track.sound || 'overdriven-guitar',
      audioMode: track.audioMode || (track.sound === 'acoustic' ? 'acoustic' : 'electric'),
      instrumentId: track.instrumentId,
      trackId: track.id,
      technique: event.technique || 'normal',
      bendSemitones: event.bendSemitones || 2,
      slideSemitones: event.slideSemitones || 2,
      effects: track.effects || {},
      pedals: track.pedals?.length ? track.pedals : track.plugins || [],
      volume: track.volume ?? 0.85,
      time: scheduledTime,
      preview
    });
  };
  playbackFlagsRef.current = { song, notesMuted };
  auditionEventRef.current = auditionEvent;

  const seek = (seconds) => {
    const target = Math.max(0, Math.min(durationSeconds, Number(seconds)));
    const resumeAfterSeek = playing;
    if (resumeAfterSeek) stopPlayback();
    setPlayhead(target); playheadRef.current = target;
    if (youtubePlayerRef.current?.seekTo) youtubePlayerRef.current.seekTo(target, true);
    else if (videoRef.current?.contentWindow) videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [target, true] }), '*');
    Object.entries(audioInstancesRef.current).forEach(([trackId, audio]) => {
      try { audio.currentTime = target; } catch { /* metadata not ready */ }
    });
    if (resumeAfterSeek) window.setTimeout(() => startPlayback(true), 0);
  };

  const stopPlayback = useCallback(() => {
    if (playingRef.current) {
      const position = Math.min(durationRef.current, Math.max(0, getTransportPosition()));
      playheadRef.current = position;
      setPlayhead(position);
    }
    playingRef.current = false;
    playbackRunRef.current += 1;
    playbackPreparingRef.current = false;
    setPreparingAudio(false);
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
    Object.values(audioInstancesRef.current).forEach(audio => audio.pause());
    if (youtubePlayerRef.current?.pauseVideo) youtubePlayerRef.current.pauseVideo();
    else if (videoRef.current?.contentWindow) videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), '*');
    stopAllNotes();
    setPlaying(false);
  }, []);

  const startPlayback = async (force = false) => {
    if (!song || (playing && !force) || playbackPreparingRef.current) return;
    stopPlayback();
    const runId = playbackRunRef.current;
    const startAt = playheadRef.current;
    const soloTracks = song.tracks.filter(track => track.solo && !track.muted);
    const activeTracks = song.tracks.filter(track => !track.muted && (!soloTracks.length || track.solo));
    playbackPreparingRef.current = true;
    setPreparingAudio(true);
    try {
      await prepareTracks(activeTracks);
      if (playbackRunRef.current !== runId) return;
      prepareTransport(song.bpm);
      activeTracks.forEach(track => {
        if (track.instrumentId === 'vocals' || track.notesMuted || notesMuted) return;
        const events = (track.events || []).slice().sort((a, b) => Number(a.startBeat || 0) - Number(b.startBeat || 0));
        const isStringTrack = String(track.instrumentId || '').includes('guitar') || track.instrumentId === 'bass';
        events.forEach(event => {
          const eventTime = beatsToSeconds(event.startBeat || 0, song.bpm);
          if (eventTime < startAt - 0.02) return;
          let automaticDuration = null;
          if (isStringTrack) {
            const sameStringNext = events.find(candidate =>
              Number(candidate.string || 1) === Number(event.string || 1) &&
              Number(candidate.startBeat || 0) > Number(event.startBeat || 0) + 0.001
            );
            automaticDuration = sameStringNext
              ? Math.max(0.04, beatsToSeconds(Number(sameStringNext.startBeat) - Number(event.startBeat || 0), song.bpm))
              : null;
          }
          scheduleTransportEvent(eventTime, scheduledTime => {
            const latest = playbackFlagsRef.current;
            const currentTrack = latest.song?.tracks.find(item => item.id === track.id);
            const currentSoloTracks = latest.song?.tracks.filter(item => item.solo && !item.muted) || [];
            if (!currentTrack || currentTrack.muted || currentTrack.notesMuted || latest.notesMuted || (currentSoloTracks.length && !currentTrack.solo)) return;
            auditionEventRef.current?.(currentTrack, event, scheduledTime, automaticDuration);
          });
        });
      });
      if (youtubePlayerRef.current?.seekTo) {
        youtubePlayerRef.current.seekTo(startAt, true);
        youtubePlayerRef.current.playVideo?.();
        if (youtubeMutedRef.current) youtubePlayerRef.current.mute?.();
        else youtubePlayerRef.current.unMute?.();
      } else if (videoRef.current?.contentWindow) {
        videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [startAt, true] }), '*');
        videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
      }
      startTransport(startAt);
      playingRef.current = true;
      setPlaying(true);
      timerRef.current = window.setInterval(() => {
        const next = Math.min(durationRef.current, Math.max(0, getTransportPosition()));
        playheadRef.current = next;
        setPlayhead(next);
        if (next >= durationRef.current) stopPlayback();
      }, 40);
    } catch (error) {
      setNotice(`Audio samples could not be prepared: ${error.message}`);
    } finally {
      if (playbackRunRef.current === runId) {
        playbackPreparingRef.current = false;
        setPreparingAudio(false);
      }
    }
  };

  const togglePlayback = () => playing ? stopPlayback() : startPlayback();

  const transposeSong = (semitones) => {
    const amount = Number(semitones);
    if (!amount) return;
    const tracks = song.tracks.map(track => ({
      ...track,
      events: track.events.map(event => ({ ...event, pitchMidi: event.pitchMidi == null ? event.pitchMidi : event.pitchMidi + amount }))
    }));
    patchSong({ tracks, key: song.key ? transposeChordName(song.key, amount) : song.key, chords: (song.chords || []).map(chord => ({ ...chord, name: transposeChordName(chord.name, amount) })), transpose: (song.transpose || 0) + amount });
  };

  const saveApiUrl = (value) => {
    const normalized = value.trim().replace(/\/$/, '');
    setApiUrl(normalized);
    localStorage.setItem('mi-chords-api-url', normalized);
    setApiState('unknown');
  };

  const checkApi = async () => {
    if (!apiUrl) { setApiState('offline'); setNotice('Add your Render API URL first.'); return; }
    setApiState('checking');
    try {
      const response = await fetch(`${apiUrl}/api/health`);
      if (!response.ok) throw new Error('Backend returned an error.');
      const result = await response.json();
      setApiState(result.status === 'ok' ? 'online' : 'offline');
      setNotice(result.status === 'ok' ? 'Backend connection is working.' : 'Backend did not report healthy status.');
    } catch (error) { setApiState('offline'); setNotice(`Backend connection failed: ${error.message}`); }
  };

  const runAnalysis = async () => {
    if (!selectedTrack?.audioAssetId) { setNotice('Import an audio stem to this track before analysis.'); return; }
    if (!apiUrl) { setNotice('Set the Render API URL in Settings before analysis.'); return; }
    setBusy(true); setAnalysisMessage('Preparing audio for analysis…');
    try {
      const asset = await getAsset(selectedTrack.audioAssetId);
      const file = new File([asset.blob], asset.name, { type: asset.type || 'audio/*' });
      const wav = await toAnalysisWav(file);
      setAnalysisMessage('Sending the stem to the analysis service…');
      const form = new FormData();
      form.append('file', wav);
      form.append('instrument', selectedTrack.instrumentId);
      const response = await fetch(`${apiUrl}/api/analyze`, { method: 'POST', body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.message || 'Analysis failed.');
      const candidates = (data.events || []).map(item => {
        const event = createEvent(selectedTrack, {
          startBeat: secondsToBeats(item.start_seconds || 0, song.bpm),
          durationBeats: Math.max(0.125, secondsToBeats(item.duration_seconds || 0.2, song.bpm)),
          pitchMidi: item.pitch_midi ?? (item.midi ?? 60),
          string: item.string || findPositionForMidi(item.pitch_midi ?? item.midi ?? 60, selectedTrack.tuning || GUITAR_TUNINGS['Standard E']).string,
          technique: item.technique || 'normal', confidence: item.confidence ?? 0.3,
          label: item.label || ''
        });
        return event;
      });
      const combined = analysisMode === 'replace' ? candidates : [...selectedTrack.events, ...candidates];
      patchTrack(selectedTrack.id, { events: combined.sort((a, b) => a.startBeat - b.startBeat) });
      setAnalysisMessage(`${candidates.length} draft events added. ${data.notice || ''}`);
      setNotice(`${candidates.length} draft events created. Treat them as suggestions and verify against the stem.`);
      if (data.engine) setAnalysisMessage(`${data.engine}: ${candidates.length} events. ${data.notice || ''}`);
    } catch (error) {
      setAnalysisMessage(error.message || 'Analysis failed.');
    } finally { setBusy(false); }
  };

  const importPublicProject = async (item) => {
    setStaticLoading(item.title || item.url);
    try {
      const response = await fetch(new URL(item.url, window.location.href));
      if (!response.ok) throw new Error('Could not fetch the project archive.');
      const project = await importSongArchive(await response.blob());
      await refreshSongs(); openSong(project); setNotice('Public project imported to your local workspace.');
    } catch (error) { setNotice(error.message); }
    finally { setStaticLoading(''); }
  };

  const filteredSongs = songs.filter(item => `${item.title} ${item.artist} ${(item.tags || []).join(' ')}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className={cx("app-shell", view === 'editor' && 'editor-shell')} data-theme={theme}>
      <header className="topbar">
        <button className="brand" onClick={() => { stopPlayback(); setView('library'); }} aria-label="Mi-Chords home">
          <img src={`${import.meta.env.BASE_URL}icon.png`} alt="" />
          <span>mi<span className="brand-dash">-</span>chords</span>
        </button>
        <div className="topbar-center">
          {view === 'editor' && song ? <><span className="crumb">Workspace</span><ChevronRight size={14}/><strong>{song.title}</strong></> : <span className="crumb">Music workspace</span>}
        </div>
        <div className="topbar-actions">
          {view === 'editor' && song && <button className="button button-quiet button-sm" onClick={async () => { const blob = await exportSong(song); downloadFile(blob, `${song.title.replace(/[^\w-]+/g, '-')}.michords`); }}><Download size={15}/> Export</button>}
          <button className="icon-button" title="Switch theme" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</button>
          <button className="icon-button" title="Settings" onClick={() => { setView('settings'); }}><Settings2 size={17}/></button>
          <div className="avatar">M</div>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="side-section-label">WORKSPACE</div>
          <button className={cx('nav-item', view === 'library' && 'active')} onClick={() => setView('library')}><Library size={17}/> My Library <span className="nav-count">{songs.length}</span></button>
          <button className={cx('nav-item', view === 'editor' && 'active')} onClick={() => song && setView('editor')} disabled={!song}><FileText size={17}/> Song editor</button>
          <button className={cx('nav-item', view === 'settings' && 'active')} onClick={() => setView('settings')}><Settings2 size={17}/> Preferences</button>
          {view !== 'editor' && <>
            <div className="side-divider"/>
            <div className="side-section-label">INSTRUMENTS</div>
            {INSTRUMENTS.map((instrument) => <button key={instrument.id} className={cx('nav-item', selectedTrack?.instrumentId === instrument.id && 'active-soft')} onClick={() => { if (song) { setSelectedTrackId(song.tracks.find(track => track.instrumentId === instrument.id)?.id); setActiveTab('track'); setView('editor'); } }} disabled={!song}><InstrumentIcon id={instrument.id} size={16}/>{instrument.name}</button>)}
          </>}
          <div className="sidebar-spacer"/>
          <div className="sidebar-footer">
            <div className="storage-note"><div className="storage-note-icon"><Save size={15}/></div><div><strong>Local-first library</strong><span>Saved in this browser</span></div></div>
            <div className="sidebar-footer-line">Mi-Chords <span>0.1.0</span></div>
          </div>
        </aside>

        <main className="main-content">
          {view === 'library' && <LibraryView
            songs={filteredSongs} search={search} setSearch={setSearch} onCreate={() => setShowNewSong(true)}
            onImport={() => fileImportRef.current?.click()} onOpen={openSong} onDelete={removeSong}
            publicProjects={publicProjects} importPublicProject={importPublicProject} staticLoading={staticLoading}
          />}
          {view === 'editor' && song && <EditorView
            song={song} track={selectedTrack} selectedEvent={selectedEvent} selectedEventId={selectedEventId}
            setSelectedEventId={setSelectedEventId} patchSong={patchSong} patchTrack={patchTrack}
            patchEvent={patchEvent} addEvent={addEvent} deleteSelectedEvent={deleteSelectedEvent} addTrack={addTrack} removeTrack={removeTrack}
            auditionEvent={auditionEvent} audioUrl={audioUrls[selectedTrack?.id]} attachAudio={() => audioImportRef.current?.click()}
            activeTab={activeTab} setActiveTab={setActiveTab} runAnalysis={runAnalysis}
            analysisMessage={analysisMessage} busy={busy} analysisMode={analysisMode} setAnalysisMode={setAnalysisMode}
            apiUrl={apiUrl} setApiUrl={saveApiUrl} apiState={apiState} checkApi={checkApi}
            transposeSong={transposeSong} playhead={playhead} seek={seek} videoRef={videoRef} youtubePlayerRef={youtubePlayerRef} youtubeMutedRef={youtubeMutedRef}
            playing={playing} togglePlayback={togglePlayback} durationSeconds={durationSeconds} preparingAudio={preparingAudio}
            audioUrls={audioUrls} masterVolume={masterVolume} setMasterVolume={setMasterVolumeState}
            notesMuted={notesMuted} setNotesMuted={setNotesMuted}
            addChord={(name, beat) => patchSong({ chords: [...(song.chords || []), { id: `chord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name, beat }] })}
          />}
          {view === 'settings' && <SettingsView apiUrl={apiUrl} setApiUrl={saveApiUrl} apiState={apiState} checkApi={checkApi} theme={theme} setTheme={setTheme} />}
        </main>
      </div>

      {showNewSong && <Modal title="Create a song" subtitle="Start a new editable project." onClose={() => setShowNewSong(false)}>
        <div className="field-stack">
          <label>Song title<input autoFocus value={newTitle} onChange={event => setNewTitle(event.target.value)} placeholder="e.g. November Rain" onKeyDown={event => event.key === 'Enter' && createNewSong()}/></label>
          <label>Artist / band<input value={newArtist} onChange={event => setNewArtist(event.target.value)} placeholder="e.g. Guns N’ Roses" onKeyDown={event => event.key === 'Enter' && createNewSong()}/></label>
          <div className="modal-note"><Music2 size={16}/> A fresh workspace is created with editable tracks for guitar, bass, drums, keys and vocals.</div>
          <div className="modal-actions"><button className="button button-quiet" onClick={() => setShowNewSong(false)}>Cancel</button><button className="button button-primary" onClick={createNewSong}><Plus size={16}/> Create song</button></div>
        </div>
      </Modal>}

      <input ref={fileImportRef} type="file" accept=".michords,.zip,application/zip" hidden onChange={event => { importProject(event.target.files?.[0]); event.target.value = ''; }}/>
      <input ref={audioImportRef} type="file" accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a" hidden onChange={event => { attachAudio(event.target.files?.[0], selectedTrackId); event.target.value = ''; }}/>
      {notice && <div className="toast" role="status"><Check size={16}/><span>{notice}</span><button onClick={() => setNotice('')}><X size={15}/></button></div>}
    </div>
  );
}

function InstrumentIcon({ id, size = 17 }) {
  const props = { size, strokeWidth: 1.8 };
  if (id.includes('guitar')) return <Music2 {...props}/>;
  if (id === 'bass') return <AudioWaveform {...props}/>;
  if (id === 'drums') return <Activity {...props}/>;
  if (id === 'piano') return <Music2 {...props}/>;
  if (id === 'vocals') return <AudioLines {...props}/>;
  return <Music2 {...props}/>;
}

function LibraryView({ songs, search, setSearch, onCreate, onImport, onOpen, onDelete, publicProjects, importPublicProject, staticLoading }) {
  return <div className="page-wrap library-page">
    <div className="page-heading-row">
      <div><div className="eyebrow">YOUR MUSIC WORKSPACE</div><h1>My Library</h1><p className="page-subtitle">Your arrangements, stems and practice projects in one place.</p></div>
      <div className="heading-actions"><button className="button button-secondary" onClick={onImport}><FileUp size={16}/> Import project</button><button className="button button-primary" onClick={onCreate}><Plus size={17}/> New song</button></div>
    </div>
    <div className="library-toolbar"><div className="search-box"><Search size={17}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search songs, artists or tags…"/><kbd>⌘ K</kbd></div><div className="library-sort"><span>{songs.length} project{songs.length === 1 ? '' : 's'}</span><span className="sort-divider"/> <span>Saved on this device</span></div></div>
    {songs.length === 0 ? <div className="empty-state">
      <div className="empty-illustration"><div className="empty-disc"><Music2 size={32}/></div><div className="empty-note note-one">♪</div><div className="empty-note note-two">♫</div></div>
      <h2>Your music starts here</h2><p>Create a song, import a Mi-Chords project, or open a project shared in the public library.</p>
      <div className="empty-actions"><button className="button button-primary" onClick={onCreate}><Plus size={16}/> Create your first song</button><button className="button button-secondary" onClick={onImport}><Upload size={16}/> Import project</button></div>
    </div> : <div className="song-grid">
      {songs.map(item => <article className="song-card" key={item.id}>
        <div className="song-art"><div className="art-lines"/><div className="art-wave">{Array.from({ length: 28 }, (_, i) => <i key={i} style={{ height: `${10 + Math.abs(Math.sin(i * 0.7)) * 55 + Math.abs(Math.cos(i * 0.19)) * 18}%` }}/>)}</div><div className="art-type">MULTI TRACK PROJECT</div><div className="art-monogram">{(item.title || 'M').slice(0, 1).toUpperCase()}</div></div>
        <div className="song-card-body"><div className="song-card-heading"><div><h3>{item.title}</h3><p>{item.artist || 'Unknown artist'}</p></div><button className="icon-button tiny" title="Delete project" onClick={() => onDelete(item)}><Trash2 size={15}/></button></div><div className="song-card-meta"><span><Music2 size={13}/>{item.tracks?.length || 0} tracks</span><span><Activity size={13}/>{item.bpm || 120} BPM</span><span>{item.key || 'C'}</span></div><button className="card-open" onClick={() => onOpen(item)}>Open project <ChevronRight size={15}/></button></div>
      </article>)}
    </div>}
    {publicProjects.length > 0 && <section className="public-library"><div className="section-heading"><div><div className="eyebrow">SHARED REPOSITORY</div><h2>Public projects</h2></div><span className="subtle-caption">Published from the frontend repository</span></div><div className="public-project-list">{publicProjects.map((item, index) => <div className="public-project" key={item.url || index}><div className="public-project-icon"><FileText size={17}/></div><div className="public-project-info"><strong>{item.title || 'Untitled project'}</strong><span>{item.artist || 'Unknown artist'}</span></div><button className="button button-quiet button-sm" disabled={Boolean(staticLoading)} onClick={() => importPublicProject(item)}>{staticLoading === item.title ? <LoaderCircle size={14} className="spin"/> : <Download size={14}/>} Import</button></div>)}</div></section>}
    <div className="library-footnote"><ShieldLocalIcon/><span>Projects are stored in this browser. Export a <b>.michords</b> backup to move them to another device or commit them to your frontend repository.</span></div>
  </div>;
}

function ShieldLocalIcon() { return <div className="footnote-icon"><Save size={14}/></div>; }

function EditorView(props) {
  const { song, track, selectedEvent, selectedEventId, setSelectedEventId, patchSong, patchTrack, patchEvent, addEvent, deleteSelectedEvent, addTrack, removeTrack, auditionEvent, audioUrl, attachAudio, activeTab, setActiveTab, runAnalysis, analysisMessage, busy, analysisMode, setAnalysisMode, apiUrl, setApiUrl, apiState, checkApi, transposeSong, playhead, seek, videoRef, youtubePlayerRef, youtubeMutedRef, playing, togglePlayback, durationSeconds, audioUrls, masterVolume, setMasterVolume, notesMuted, setNotesMuted, addChord, preparingAudio } = props;
  const songYoutube = youtubeId(song.youtubeUrl);
  const [youtubeMuted, setYoutubeMuted] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState('edit');
  useEffect(() => setYoutubeMuted(false), [song.id]);
  useEffect(() => {
    youtubeMutedRef.current = youtubeMuted;
    if (youtubePlayerRef.current?.mute) {
      if (youtubeMuted) youtubePlayerRef.current.mute(); else youtubePlayerRef.current.unMute();
    }
  }, [youtubeMuted]);
  useEffect(() => {
    const onSpace = event => {
      if (event.code !== 'Space' || event.repeat || activeTab !== 'track') return;
      const target = event.target;
      const tag = target?.tagName?.toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(tag) || target?.isContentEditable) return;
      event.preventDefault();
      togglePlayback();
    };
    window.addEventListener('keydown', onSpace);
    return () => window.removeEventListener('keydown', onSpace);
  }, [activeTab, togglePlayback]);
  useEffect(() => {
    if (videoRef.current?.contentWindow) {
      const command = youtubeMuted ? 'mute' : 'unMute';
      videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: command, args: [] }), '*');
    }
  }, [youtubeMuted, songYoutube, videoRef]);
  const primaryTools = [
    ['track', 'Arrangement', FileText], ['lyrics', 'Chords & lyrics', BookOpen], ['mix', 'Mixer', SlidersHorizontal]
  ];
  return <div className="editor-layout">
    <div className="editor-topline"><button className="back-link" onClick={() => window.dispatchEvent(new CustomEvent('mi-chords-library'))}><ArrowLeft size={15}/> Library</button><div className="song-title-edit"><input value={song.title} onChange={event => patchSong({ title: event.target.value })} aria-label="Song title"/><span>by</span><input value={song.artist} onChange={event => patchSong({ artist: event.target.value })} aria-label="Artist"/></div><div className="save-state"><span className="save-dot"/> Auto-saved locally</div></div>
    <div className="editor-tool-nav">
      <div className="editor-tabs">{primaryTools.map(([id, label, Icon]) => <button key={id} className={cx('editor-tab', activeTab === id && 'active')} onClick={() => setActiveTab(id)}><Icon size={16}/>{label}</button>)}</div>
      <label className="more-tools-select"><span>MORE</span><select value={['video', 'analysis', 'settings'].includes(activeTab) ? activeTab : ''} onChange={event => event.target.value && setActiveTab(event.target.value)}><option value="">Tools…</option><option value="video">Video & sync</option><option value="analysis">Audio analysis</option><option value="settings">Song settings</option></select></label>
    </div>
    <div className="transport-bar">
      <div className="transport-main"><button className="transport-play" onClick={togglePlayback} disabled={preparingAudio}>{playing ? <Pause size={18} fill="currentColor"/> : preparingAudio ? <LoaderCircle size={18} className="spin"/> : <Play size={18} fill="currentColor"/>}</button><div className="transport-time"><strong>{fmtTime(playhead)}</strong><span>/ {fmtTime(durationSeconds)}</span></div><input aria-label="Playback position" type="range" min="0" max={Math.max(1, durationSeconds)} step="0.01" value={Math.min(playhead, durationSeconds)} onChange={event => seek(Number(event.target.value))} className="transport-range"/><div className="transport-tempo"><span>BPM</span><input type="number" min="30" max="300" value={song.bpm} onChange={event => patchSong({ bpm: Math.max(30, Math.min(300, Number(event.target.value) || 120)) })}/></div><div className="transport-volume"><Volume2 size={16}/><input type="range" min="0" max="1" step="0.01" value={masterVolume} onChange={event => setMasterVolume(Number(event.target.value))}/></div><div className="workspace-mode-toggle" role="group" aria-label="Editor mode"><button className={cx(workspaceMode === 'edit' && 'active')} onClick={() => setWorkspaceMode('edit')}>Edit</button><button className={cx(workspaceMode === 'play' && 'active')} onClick={() => setWorkspaceMode('play')}>Play</button></div><button className={cx('generated-audio-toggle', notesMuted && 'muted')} title={notesMuted ? 'Enable generated notes' : 'Mute generated notes'} onClick={() => setNotesMuted(!notesMuted)}>{notesMuted ? <VolumeX size={15}/> : <Volume2 size={15}/>} Notes {notesMuted ? 'off' : 'on'}</button></div>
      <div className="transport-tags"><span>{song.key || 'C'} key</span><span>{song.timeSignature || '4/4'}</span><span>{song.tracks.filter(row => row.audioAssetId).length} stems</span><span className="space-hint">Space: play / pause</span></div>
    </div>
    {songYoutube && <div className="reference-player-strip"><div className="reference-player-frame"><iframe ref={videoRef} title="Original song reference" src={`https://www.youtube.com/embed/${songYoutube}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen onLoad={() => videoRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func: youtubeMuted ? 'mute' : 'unMute', args: [] }), '*')}/></div><div className="reference-player-copy"><div className="eyebrow">ORIGINAL REFERENCE</div><strong>Video stays available while you edit</strong><span>Seeking in the project timeline also seeks this player.</span><label className="inline-check"><input type="checkbox" checked={youtubeMuted} onChange={event => setYoutubeMuted(event.target.checked)}/> Mute original video audio</label></div></div>}
    <div className="editor-body">
      <div className="track-rail"><div className="track-rail-heading"><span>TRACKS</span><span>{song.tracks.length}</span></div>
        {song.tracks.map(item => <button key={item.id} onClick={() => { window.dispatchEvent(new CustomEvent('mi-chords-select-track', { detail: item.id })); setActiveTab('track'); }} className={cx('track-rail-item', track?.id === item.id && 'selected')}><span className={`track-mark ${getTrackInfo(item).color}`}>{<InstrumentIcon id={item.instrumentId} size={15}/>}</span><span className="track-rail-name"><strong>{item.name}</strong><small>{item.events?.length || 0} notes{item.audioAssetId ? ' · audio' : ''}</small></span><span className={cx('track-state-dot', item.audioAssetId && 'has-audio')}/></button>)}
        <div className="add-track-control"><Plus size={14}/><select value="" aria-label="Add instrument track" onChange={event => { if (event.target.value) addTrack(event.target.value); }}><option value="">Add instrument track…</option>{INSTRUMENTS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      </div>
      <div className="editor-panel">
        {activeTab === 'track' && track && <TrackEditor track={track} song={song} removeTrack={removeTrack} selectedEvent={selectedEvent} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId} patchTrack={patchTrack} patchEvent={patchEvent} addEvent={addEvent} deleteSelectedEvent={deleteSelectedEvent} auditionEvent={auditionEvent} audioUrl={audioUrl} attachAudio={attachAudio} playhead={playhead} mode={workspaceMode} seek={seek} playing={playing} togglePlayback={togglePlayback}/>}
        {activeTab === 'lyrics' && <LyricsEditor song={song} patchSong={patchSong} addChord={addChord}/>}
        {activeTab === 'mix' && <Mixer song={song} patchTrack={patchTrack} audioUrls={audioUrls}/>}
        {activeTab === 'video' && <VideoPanel song={song} patchSong={patchSong} seek={seek} songYoutube={songYoutube} playhead={playhead} playing={playing} togglePlayback={togglePlayback} youtubeMuted={youtubeMuted} setYoutubeMuted={setYoutubeMuted}/>} 
        {activeTab === 'analysis' && <AnalysisPanel track={track} runAnalysis={runAnalysis} analysisMessage={analysisMessage} busy={busy} analysisMode={analysisMode} setAnalysisMode={setAnalysisMode} apiUrl={apiUrl} setApiUrl={setApiUrl} apiState={apiState} checkApi={checkApi}/>}
        {activeTab === 'settings' && <SongSettings song={song} track={track} patchSong={patchSong} patchTrack={patchTrack} transposeSong={transposeSong}/>}
      </div>
    </div>
  </div>;
}

function TrackEditor({ track, song, selectedEvent, selectedEventId, setSelectedEventId, patchTrack, patchEvent, addEvent, deleteSelectedEvent, removeTrack, auditionEvent, audioUrl, attachAudio, playhead, mode, seek, playing, togglePlayback }) {
  const info = getTrackInfo(track);
  const isGuitar = info.type === 'guitar' || info.type === 'bass';
  const updateEvent = (patch) => selectedEvent && patchEvent(track.id, selectedEvent.id, patch);
  const addPowerChord = () => {
    const startBeat = track.events.length ? Math.max(...track.events.map(event => event.startBeat || 0)) + 1 : 0;
    const tuning = track.tuning || GUITAR_TUNINGS['Standard E'];
    const root = tuning[0];
    const voicing = [
      { pitchMidi: root, string: tuning.length },
      { pitchMidi: root + 7, string: tuning.length - 1 },
      { pitchMidi: root + 12, string: tuning.length - 2 }
    ];
    const chordLabel = `${midiName(root)}5 power chord`;
    const added = voicing.map(note => createEvent(track, { ...note, startBeat, durationBeats: 1, label: chordLabel }));
    patchTrack(track.id, { events: [...track.events, ...added].sort((a, b) => a.startBeat - b.startBeat) });
    setSelectedEventId(added[0].id);
  };
  return <div className="track-editor">
    <div className="track-heading"><div className={`track-large-icon ${info.color}`}><InstrumentIcon id={track.instrumentId} size={24}/></div><div className="track-heading-copy"><div className="eyebrow">{info.notation.toUpperCase()} TRACK</div><input className="track-name-input" value={track.name} onChange={event => patchTrack(track.id, { name: event.target.value })} aria-label="Track name"/><p>{info.type === 'audio' ? 'Audio stem and lyric reference' : info.type === 'drums' ? 'Percussion events in one drum grid' : info.type === 'keys' ? 'Piano roll with direct note editing' : 'Editable strings, frets and articulations'}</p></div><div className="track-heading-actions"><button className="button button-secondary" onClick={attachAudio}><Upload size={15}/> {track.audioAssetId ? 'Replace stem' : 'Import stem'}</button>{track.instrumentId === 'riff-guitar' && <button className="button button-secondary" onClick={addPowerChord}><Plus size={15}/> Power chord</button>}<button className="button button-primary" onClick={() => addEvent()} disabled={info.type === 'audio'}><Plus size={16}/> Add {info.type === 'drums' ? 'hit' : 'note'}</button><button className="icon-button danger-hover" title="Remove this track" onClick={() => removeTrack(track.id)}><Trash2 size={16}/></button></div></div>
    {(info.type === 'guitar' || info.type === 'bass' || info.type === 'keys') && <PedalBoard track={track} patchTrack={patchTrack}/>}
    {track.audioAssetId && <div className="attached-audio"><div className="attached-audio-icon"><AudioLines size={18}/></div><div className="attached-audio-copy"><strong>{track.audioName || 'Audio stem attached'}</strong><span>Stored inside this project · included in .michords exports</span></div><span className="audio-ready"><span/> Ready</span></div>}
    {isGuitar && <GuitarTabView track={track} song={song} selectedEventId={selectedEventId} selectedEvent={selectedEvent} setSelectedEventId={setSelectedEventId} patchEvent={patchEvent} addEvent={addEvent} deleteSelectedEvent={deleteSelectedEvent} auditionEvent={auditionEvent} mode={mode} playhead={playhead} seek={seek} playing={playing} togglePlayback={togglePlayback}/ >}
    {track.instrumentId === 'drums' && <DrumPadView track={track} song={song} mode={mode} playhead={playhead} seek={seek} playing={playing} addEvent={addEvent} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId}/>} 
    {track.instrumentId === 'piano' && <PianoView track={track} song={song} selectedEventId={selectedEventId} selectedEvent={selectedEvent} setSelectedEventId={setSelectedEventId} patchEvent={patchEvent} addEvent={addEvent} deleteSelectedEvent={deleteSelectedEvent} auditionEvent={auditionEvent} mode={mode} playhead={playhead} seek={seek} playing={playing} togglePlayback={togglePlayback}/>}
    {track.instrumentId === 'vocals' && <VocalsPanel track={track} patchTrack={patchTrack}/>}
    {selectedEvent && info.type !== 'audio' && !isGuitar && track.instrumentId !== 'piano' && <EventInspector track={track} event={selectedEvent} patchEvent={patchEvent} deleteEvent={deleteSelectedEvent} audition={() => auditionEvent(track, selectedEvent)} song={song}/>}
    <div className="track-bottom-row"><span><span className="tiny-dot"/> {mode === 'play' ? 'Play mode · click the grid to move the playhead' : 'Edit mode · click a note to change it'}</span><span>Position {fmtTime(playhead)}</span></div>
  </div>;
}

const PEDAL_TYPES = {
  drive: {
    name: 'HIGH GAIN AMP', category: 'GAIN', description: 'Aggressive multi-stage rock and metal amp tone',
    defaults: { drive: 0.93, tone: 0.58, output: 1.08, mix: 1 },
    controls: [['drive', 'Gain', 0, 1, 0.01, '%'], ['tone', 'Tone', 0, 1, 0.01, '%'], ['output', 'Output', 0, 1.8, 0.01, '%']]
  },
  delay: {
    name: 'ANALOG DELAY', category: 'TIME', description: 'Repeating echo with feedback',
    defaults: { mode: 'echo', mix: 0.24, time: 0.28, feedback: 0.28, decay: 1.8 },
    controls: [['time', 'Time', 0.04, 1.5, 0.01, 's'], ['feedback', 'Feedback', 0, 0.78, 0.01, '%'], ['mix', 'Level', 0, 0.85, 0.01, '%']]
  },
  reverb: {
    name: 'ROOM REVERB', category: 'SPACE', description: 'Room and amplifier ambience',
    defaults: { mix: 0.2, decay: 1.7 },
    controls: [['decay', 'Decay', 0.3, 6, 0.1, 's'], ['mix', 'Level', 0, 0.85, 0.01, '%']]
  },
  chorus: {
    name: 'CHORUS', category: 'MODULATION', description: 'Adds width and movement to the signal',
    defaults: { mix: 0.22, rate: 0.8, depth: 0.45 },
    controls: [['rate', 'Rate', 0.1, 5, 0.1, 'Hz'], ['depth', 'Depth', 0, 1, 0.01, '%'], ['mix', 'Level', 0, 0.8, 0.01, '%']]
  },
  tremolo: {
    name: 'TREMOLO', category: 'MODULATION', description: 'Rhythmic volume modulation',
    defaults: { depth: 0.35, rate: 4.5 },
    controls: [['rate', 'Rate', 0.2, 12, 0.1, 'Hz'], ['depth', 'Depth', 0, 1, 0.01, '%']]
  },
  wah: {
    name: 'AUTO WAH', category: 'FILTER', description: 'Touch-sensitive resonant filter sweep',
    defaults: { frequency: 950, octaves: 3, sensitivity: -28, resonance: 5, mix: 0.85 },
    controls: [['frequency', 'Center', 250, 2600, 10, 'Hz'], ['octaves', 'Sweep', 1, 6, 0.1, 'oct'], ['sensitivity', 'Sensitivity', -40, 0, 1, 'dB'], ['resonance', 'Resonance', 0.5, 14, 0.1, 'Q'], ['mix', 'Level', 0, 1, 0.01, '%']]
  },
  compressor: {
    name: 'COMPRESSOR', category: 'DYNAMICS', description: 'Controls peaks and evens out the signal',
    defaults: { threshold: -18, ratio: 3 },
    controls: [['threshold', 'Threshold', -50, 0, 1, 'dB'], ['ratio', 'Ratio', 1, 16, 0.1, ':1']]
  },
  eq: {
    name: '3-BAND EQUALIZER', category: 'TONE', description: 'Shapes low, mid and high frequencies',
    defaults: { low: 0, mid: 0, high: 0 },
    controls: [['low', 'Low', -12, 12, 0.5, 'dB'], ['mid', 'Mid', -12, 12, 0.5, 'dB'], ['high', 'High', -12, 12, 0.5, 'dB']]
  }
};

function PedalBoard({ track, patchTrack }) {
  const isKeys = track.instrumentId === 'piano';
  const isGuitar = getTrackInfo(track).type === 'guitar';
  const [expanded, setExpanded] = useState(false);
  const effects = { gain: 1.15, acousticTail: 2.4, release: 0.42, reverb: 0.12, cutoff: 5600, resonance: 0.12, ...(track.effects || {}) };
  const selectedSound = track.sound === 'acoustic' || track.sound === 'acoustic-guitar'
    ? 'acoustic-guitar'
    : track.sound === 'clean' || track.sound === 'electric' || track.sound === 'electric-guitar'
      ? 'electric-guitar'
      : 'overdriven-guitar';
  const storedPedals = Array.isArray(track.pedals) ? track.pedals : Array.isArray(track.plugins) ? track.plugins : [];
  const pedals = storedPedals.slice(0, 3).map(pedal => {
    const normalized = pedal?.type === 'overdrive' ? { ...pedal, type: 'drive' } : pedal;
    return normalized?.type === 'drive' && normalized.params?.tone == null
      ? { ...normalized, params: { ...(normalized.params || {}), drive: 0.93, tone: 0.58, output: 1.08, mix: 1 } }
      : normalized;
  });
  const setEffects = patch => patchTrack(track.id, { effects: { ...effects, ...patch } });
  const setSound = sound => patchTrack(track.id, { sound, audioMode: sound === 'acoustic-guitar' ? 'acoustic' : 'electric' });
  const addPedal = type => {
    if (pedals.length >= 3 || !PEDAL_TYPES[type]) return;
    const definition = PEDAL_TYPES[type];
    patchTrack(track.id, { pedals: [...pedals, { id: createId('pedal'), type, enabled: true, params: { ...definition.defaults } }] });
  };
  const updatePedal = (pedalId, patch) => patchTrack(track.id, {
    pedals: pedals.map(pedal => pedal.id === pedalId ? { ...pedal, ...patch } : pedal)
  });
  const updatePedalParam = (pedal, key, value) => updatePedal(pedal.id, { params: { ...(pedal.params || {}), [key]: value } });
  const removePedal = pedalId => patchTrack(track.id, { pedals: pedals.filter(pedal => pedal.id !== pedalId) });
  const valueLabel = (value, step, suffix) => {
    const precision = step < 1 ? (step < 0.1 ? 2 : 1) : 0;
    return suffix === '%' ? `${Math.round(Number(value) * 100)}%` : `${Number(value).toFixed(precision)} ${suffix}`;
  };
  return <section className="pedal-board">
    <div className="pedal-board-heading">
      <div><span className="eyebrow">INSTRUMENT & TONE</span><strong>{isGuitar ? 'Guitar pedalboard' : isKeys ? 'Piano sound' : 'Instrument level'}</strong>
        <small>{isGuitar ? 'Pedal settings are stored inside this song and this guitar track.' : 'These controls belong only to this track.'}</small></div>
      <button className="pedal-collapse" onClick={() => setExpanded(value => !value)}>{expanded ? 'Hide controls' : 'Show controls'} <ChevronRight className={expanded ? 'rotate-down' : ''} size={15}/></button>
    </div>
    {expanded && <>
      {isGuitar && <div className="guitar-sound-choice">
        <label><span>GUITAR SOUND</span><select value={selectedSound} onChange={event => setSound(event.target.value)}>
          <option value="acoustic-guitar">Acoustic guitar</option>
          <option value="electric-guitar">Clean electric guitar</option>
          <option value="overdriven-guitar">Overdriven electric guitar</option>
        </select></label>
        <span className="sample-status"><i/> Uses SOUNDS/{selectedSound}/ samples</span>
      </div>}
      {isKeys ? <div className="pedal-grid instrument-basic-controls">
        <label className="pedal-slider"><span>Output</span><b>{Math.round(effects.gain * 100)}%</b><input type="range" min="0" max="1.5" step="0.01" value={effects.gain} onChange={event => setEffects({ gain: Number(event.target.value) })}/></label>
        {track.sound === 'synth' ? <>
          <label className="pedal-slider"><span>Filter cutoff</span><b>{Math.round(effects.cutoff)} Hz</b><input type="range" min="300" max="16000" step="50" value={effects.cutoff} onChange={event => setEffects({ cutoff: Number(event.target.value) })}/></label>
          <label className="pedal-slider"><span>Resonance</span><b>{Math.round(effects.resonance * 100)}%</b><input type="range" min="0" max="1" step="0.01" value={effects.resonance} onChange={event => setEffects({ resonance: Number(event.target.value) })}/></label>
        </> : <>
          <label className="pedal-slider"><span>Release</span><b>{effects.release.toFixed(2)} s</b><input type="range" min="0.05" max="2.5" step="0.05" value={effects.release} onChange={event => setEffects({ release: Number(event.target.value) })}/></label>
          <label className="pedal-slider"><span>Room reverb</span><b>{Math.round(effects.reverb * 100)}%</b><input type="range" min="0" max="0.85" step="0.01" value={effects.reverb} onChange={event => setEffects({ reverb: Number(event.target.value) })}/></label>
        </>}
      </div> : isGuitar && selectedSound === 'acoustic-guitar' ? <div className="pedal-grid instrument-basic-controls">
        <label className="pedal-slider"><span>Output / gain</span><b>{Math.round(effects.gain * 100)}%</b><input type="range" min="0" max="1.5" step="0.01" value={effects.gain} onChange={event => setEffects({ gain: Number(event.target.value) })}/></label>
        <label className="pedal-slider"><span>Release / sustain</span><b>{effects.acousticTail.toFixed(2)} s</b><input type="range" min="0.15" max="6" step="0.05" value={effects.acousticTail} onChange={event => setEffects({ acousticTail: Number(event.target.value) })}/></label>
      </div> : isGuitar ? <>
        <div className="pedal-rack-heading"><div><strong>Tone.js signal chain</strong><small>Up to three pedals. The order here is the order in which the sound passes through them.</small></div><span>{pedals.length}/3 pedals</span></div>
        <div className="tone-pedal-rack">
          {pedals.map((pedal, index) => {
            const definition = PEDAL_TYPES[pedal.type] || PEDAL_TYPES.drive;
            const params = { ...definition.defaults, ...(pedal.params || {}) };
            return <article className={`tone-stompbox ${pedal.enabled ? 'enabled' : 'bypassed'} tone-${pedal.type}`} key={pedal.id}>
              <div className="stompbox-screws" aria-hidden="true"><i/><i/><i/><i/></div>
              <div className="stompbox-brand-row"><span>MI-CHORDS · TONE</span><span>UNIT {String(index + 1).padStart(2, '0')}</span></div>
              <div className="stompbox-faceplate">
                <div className="stompbox-title-row"><strong>{definition.name}</strong><button className="stompbox-remove" title="Remove pedal" aria-label={`Remove ${definition.name}`} onClick={() => removePedal(pedal.id)}><X size={14}/></button></div>
                <div className="stompbox-subtitle">{definition.category} / {definition.description}</div>
                {pedal.type === 'delay' && <label className="stompbox-mode-select"><span>DELAY MODE</span><select value={params.mode || 'echo'} disabled={!pedal.enabled} onChange={event => updatePedalParam(pedal, 'mode', event.target.value)}><option value="echo">Echo · repeating delay</option><option value="lengthen">Lengthen · smooth tail, no clear repeats</option></select></label>}
                <div className="stompbox-control-list">{(pedal.type === 'delay' && params.mode === 'lengthen' ? [['decay', 'Tail length', 0.3, 8, 0.1, 's'], ['mix', 'Tail level', 0, 0.9, 0.01, '%']] : definition.controls).map(([key, label, min, max, step, suffix]) => <label className="stompbox-control" key={key}>
                  <span>{label}</span><b>{valueLabel(params[key], step, suffix)}</b>
                  <input type="range" min={min} max={max} step={step} value={params[key]} disabled={!pedal.enabled} onChange={event => updatePedalParam(pedal, key, Number(event.target.value))}/>
                </label>)}</div>
                <div className="stompbox-bottom-row">
                  <span className={`stompbox-status ${pedal.enabled ? 'active' : ''}`}><i/>{pedal.enabled ? 'SIGNAL ACTIVE' : 'BYPASSED'}</span>
                  <button className={`stompbox-footswitch ${pedal.enabled ? 'on' : ''}`} onClick={() => updatePedal(pedal.id, { enabled: !pedal.enabled })} aria-pressed={pedal.enabled} title={pedal.enabled ? 'Bypass pedal' : 'Enable pedal'}><span/>{pedal.enabled ? 'ON' : 'OFF'}</button>
                </div>
              </div>
            </article>;
          })}
          {pedals.length === 0 && <div className="pedal-empty-state"><strong>Your pedalboard is empty</strong><span>Add a pedal below. Each one is a Tone.js effect and can be enabled or bypassed independently.</span></div>}
        </div>
        <div className="pedal-add-row"><label><span>ADD A PEDAL</span><select value="" disabled={pedals.length >= 3} onChange={event => { if (event.target.value) addPedal(event.target.value); }}><option value="">Choose a pedal…</option>{Object.entries(PEDAL_TYPES).map(([type, definition]) => <option key={type} value={type}>{definition.name} · {definition.category}</option>)}</select></label><span>{pedals.length >= 3 ? 'Maximum of 3 pedals reached.' : `${3 - pedals.length} free ${3 - pedals.length === 1 ? 'slot' : 'slots'}`}</span></div>
        <div className="tone-engine-note"><AudioWaveform size={14}/><span>Audio engine: Tone.js · no VST or VST3 files required. Pedals and their settings are saved with this song.</span></div>
      </> : <div className="pedal-grid instrument-basic-controls">
        <label className="pedal-slider"><span>Output / gain</span><b>{Math.round(effects.gain * 100)}%</b><input type="range" min="0" max="1.5" step="0.01" value={effects.gain} onChange={event => setEffects({ gain: Number(event.target.value) })}/></label>
        {isKeys && <label className="pedal-slider"><span>Release</span><b>{effects.release.toFixed(2)} s</b><input type="range" min="0.05" max="2.5" step="0.05" value={effects.release} onChange={event => setEffects({ release: Number(event.target.value) })}/></label>}
      </div>}
    </>}
  </section>;
}

function tabEventLabel(event, fret) {
  const bendTarget = fret + Math.max(1, Math.round(event.bendSemitones || 2));
  const slideTarget = fret + Math.max(1, Math.round(event.slideSemitones || 2));
  switch (event.technique) {
    case 'bend': return `${fret}b${bendTarget}`;
    case 'bend-release': return `${fret}b${bendTarget}r${fret}`;
    case 'pre-bend': return `pb${bendTarget}r${fret}`;
    case 'vibrato': return `${fret}~`;
    case 'slide-up': return `${fret}/${slideTarget}`;
    case 'slide-down': return `${fret}\\${Math.max(0, fret - (slideTarget - fret))}`;
    case 'hammer-on': return `${fret}h`;
    case 'pull-off': return `${fret}p`;
    case 'palm-mute': return `${fret}.`;
    case 'harmonic': return `<${fret}>`;
    case 'let-ring': return `${fret}~`;
    default: return String(fret);
  }
}

function GuitarTabView({ track, song, selectedEventId, selectedEvent, setSelectedEventId, patchEvent, addEvent, deleteSelectedEvent, auditionEvent, mode, playhead, seek, playing }) {
  const tuning = track.tuning || GUITAR_TUNINGS['Standard E'];
  const labels = tuning.map(midiName).reverse();
  const events = track.events || [];
  const playBeat = secondsToBeats(playhead, song.bpm);
  const lastBeat = Math.max(16, playBeat + 4, ...events.map(event => Number(event.startBeat || 0) + 0.25));
  const bars = Math.max(2, Math.ceil(lastBeat / 4));
  const barsPerLine = 2;
  const lineCount = Math.ceil(bars / barsPerLine);
  const slotsPerBar = 16;
  const eventAt = new Map(events.map(event => [`${event.string || 1}:${Math.round((event.startBeat || 0) * 4)}`, event]));
  const nextEventById = new Map();
  const orderedEvents = events.slice().sort((a, b) => Number(a.startBeat || 0) - Number(b.startBeat || 0));
  const lastEventByString = new Map();
  orderedEvents.forEach(current => {
    const string = Number(current.string || 1);
    const previous = lastEventByString.get(string);
    if (previous) nextEventById.set(previous.id, current);
    lastEventByString.set(string, current);
  });
  const selectedString = selectedEvent ? Math.max(1, Math.min(tuning.length, Number(selectedEvent.string || 1))) : 1;
  const selectedOpenMidi = tuning[tuning.length - selectedString];
  const selectedFret = selectedEvent ? Math.max(0, Math.min(36, getFretForEvent(selectedEvent, track) ?? 0)) : 0;
  const updateSelected = patch => selectedEvent && patchEvent(track.id, selectedEvent.id, patch);
  const auditionRef = useRef(auditionEvent);
  auditionRef.current = auditionEvent;
  const dragStateRef = useRef(null);
  const didDragRef = useRef(false);
  useEffect(() => {
    if (!selectedEvent || mode !== 'edit') return;
    auditionRef.current?.(track, selectedEvent, undefined, 0.95, true);
  }, [selectedEvent?.id, selectedEvent?.pitchMidi, selectedEvent?.startBeat, selectedEvent?.string, selectedEvent?.technique, selectedEvent?.bendSemitones, selectedEvent?.slideSemitones, selectedEvent?.velocity, mode]);
  const updateFret = raw => {
    const fret = Math.max(0, Math.min(36, Number(raw) || 0));
    updateSelected({ pitchMidi: selectedOpenMidi + fret });
  };
  const updateString = raw => {
    const string = Math.max(1, Math.min(tuning.length, Number(raw) || 1));
    const openMidi = tuning[tuning.length - string];
    updateSelected({ string, pitchMidi: openMidi + selectedFret });
  };
  useEffect(() => {
    const onKeyDown = event => {
      if (!selectedEvent || mode !== 'edit') return;
      const targetTag = event.target?.tagName?.toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(targetTag) || event.target?.isContentEditable) return;
      const startBeat = Number(selectedEvent.startBeat || 0);
      const pitchMidi = Number(selectedEvent.pitchMidi ?? selectedOpenMidi ?? 0);
      if (event.key === 'ArrowLeft') updateSelected({ startBeat: Math.max(0, startBeat - 0.25) });
      else if (event.key === 'ArrowRight') updateSelected({ startBeat: startBeat + 0.25 });
      else if (event.key === 'ArrowUp') updateSelected({ pitchMidi: Math.min(selectedOpenMidi + 36, pitchMidi + 1) });
      else if (event.key === 'ArrowDown') updateSelected({ pitchMidi: Math.max(selectedOpenMidi, pitchMidi - 1) });
      else if (event.key === 'Delete' || event.key === 'Backspace') deleteSelectedEvent();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEvent, mode, selectedOpenMidi, patchEvent, track.id, deleteSelectedEvent]);

  const handleGridPointerDown = pointerEvent => {
    if (mode !== 'edit' || pointerEvent.button !== 0) return;
    const cell = pointerEvent.target.closest?.('.tab-cell');
    const eventId = cell?.dataset?.eventId;
    const note = events.find(item => item.id === eventId);
    if (!note) return;
    pointerEvent.preventDefault();
    didDragRef.current = false;
    const slot = Math.round(Number(note.startBeat || 0) * 4);
    dragStateRef.current = { pointerId: pointerEvent.pointerId, eventId, fret: getFretForEvent(note, track) ?? 0, lastSlot: slot, lastString: Number(note.string || 1) };
    setSelectedEventId(eventId);
    pointerEvent.currentTarget.setPointerCapture?.(pointerEvent.pointerId);
  };
  const handleGridPointerMove = pointerEvent => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== pointerEvent.pointerId || mode !== 'edit') return;
    const pointed = document.elementFromPoint(pointerEvent.clientX, pointerEvent.clientY);
    const cell = pointed?.closest?.('.tab-cell');
    if (!cell) return;
    const slot = Number(cell.dataset.slotIndex);
    const string = Number(cell.dataset.stringNumber);
    if (!Number.isFinite(slot) || !Number.isFinite(string) || string < 1 || string > tuning.length) return;
    if (slot === drag.lastSlot && string === drag.lastString) return;
    const occupied = events.some(item => item.id !== drag.eventId && Number(item.string || 1) === string && Math.round(Number(item.startBeat || 0) * 4) === slot);
    if (occupied) return;
    const fret = Math.max(0, Math.min(36, Number(drag.fret) || 0));
    const openMidi = tuning[tuning.length - string];
    patchEvent(track.id, drag.eventId, { startBeat: slot / 4, string, pitchMidi: openMidi + fret });
    drag.lastSlot = slot;
    drag.lastString = string;
    didDragRef.current = true;
  };
  const handleGridPointerUp = pointerEvent => {
    if (dragStateRef.current?.pointerId !== pointerEvent.pointerId) return;
    dragStateRef.current = null;
    window.setTimeout(() => { if (!dragStateRef.current) didDragRef.current = false; }, 0);
  };
  const handleGridClickCapture = clickEvent => {
    if (!didDragRef.current) return;
    didDragRef.current = false;
    clickEvent.preventDefault();
    clickEvent.stopPropagation();
  };

  const playheadLine = Math.max(0, Math.min(lineCount - 1, Math.floor(playBeat / (barsPerLine * 4))));
  const activeSystemRef = useRef(null);
  useEffect(() => {
    if (playing && activeSystemRef.current) activeSystemRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [playing, playheadLine]);
  return <div className="tab-card">
    <div className="notation-toolbar tab-toolbar">
      <div className="notation-title-group"><span className="notation-label">GUITAR TAB</span><span className="notation-meta">{track.tuningName || 'Custom tuning'} · {song.timeSignature || '4/4'}</span></div>
      <div className="tab-toolbar-actions">
        <span className="tab-count-meta">{events.length} {events.length === 1 ? 'note' : 'notes'} · {bars} bars</span>
      </div>
    </div>

    {selectedEvent ? <div className="inline-note-tools tab-note-inspector">
      <div className="selected-note-summary"><span className="selected-note-indicator"/><div><strong>{midiName(selectedEvent.pitchMidi)}</strong><small>Selected note</small></div></div>
      <label className="tab-field tab-fret-field"><span>FRET</span><input type="number" min="0" max="36" step="1" value={selectedFret} aria-label="Selected note fret" onChange={event => updateFret(event.target.value)}/></label>
      <label className="tab-field tab-string-field"><span>STRING</span><select value={selectedString} onChange={event => updateString(event.target.value)}>{Array.from({ length: tuning.length }, (_, index) => {
        const string = index + 1;
        return <option key={string} value={string}>{string} · {midiName(tuning[tuning.length - string])}</option>;
      })}</select></label>
      <label className="tab-field tab-beat-field"><span>START BEAT</span><input type="number" min="0" step="0.25" value={Number(selectedEvent.startBeat || 0)} onChange={event => updateSelected({ startBeat: Math.max(0, Number(event.target.value) || 0) })}/></label>
      <div className="tab-field tab-auto-length"><span>NOTE END</span><strong>Auto</strong><small>Next note on this string</small></div>
      <label className="tab-field tab-technique-field"><span>TECHNIQUE</span><select value={selectedEvent.technique || 'normal'} onChange={event => updateSelected({ technique: event.target.value })}>{TECHNIQUES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
      <div className="tab-note-actions"><button className="mini-action" title="Play selected note" aria-label="Play selected note" onClick={() => auditionEvent(track, selectedEvent)}><Play size={15}/></button><button className="mini-action danger" title="Delete selected note" aria-label="Delete selected note" onClick={deleteSelectedEvent}><Trash2 size={15}/></button></div>
    </div> : <div className="tab-note-inspector tab-note-empty"><span className="selected-note-placeholder"><Music2 size={17}/></span><div><strong>No note selected</strong><small>Click a fret number to edit it, or click an empty string position to add a note.</small></div></div>}

    <div className="tab-grid" aria-label="Editable guitar tablature" onPointerDown={handleGridPointerDown} onPointerMove={handleGridPointerMove} onPointerUp={handleGridPointerUp} onPointerCancel={handleGridPointerUp} onClickCapture={handleGridClickCapture}>
      <div className="tab-grid-inner">
        {Array.from({ length: lineCount }, (_, lineIndex) => {
          const firstBar = lineIndex * barsPerLine;
          const lineBars = Math.max(1, Math.min(barsPerLine, bars - firstBar));
          const lineSlots = lineBars * slotsPerBar;
          const lineStartSlot = firstBar * slotsPerBar;
          const isPlayheadLine = lineIndex === playheadLine;
          const playheadFraction = Math.max(0, Math.min(1, (playBeat - firstBar * 4) / (lineBars * 4)));
          return <div className="tab-system" key={lineIndex} ref={isPlayheadLine ? activeSystemRef : null} style={{ '--playhead-progress': playheadFraction }}>
            <div className="tab-system-caption"><span>Bars {firstBar + 1}–{firstBar + lineBars}</span><small>{track.tuningName || 'Custom tuning'}</small></div>
            <div className="tab-ruler"><span className="string-label">BEAT</span><div className="tab-ruler-track" style={{ gridTemplateColumns: `repeat(${lineSlots}, minmax(0, 1fr))` }}>{Array.from({ length: lineSlots }, (_, slot) => {
              const localBar = Math.floor(slot / slotsPerBar);
              const beatInBar = Math.floor((slot % slotsPerBar) / 4) + 1;
              return <span key={slot} className={cx(slot % slotsPerBar === 0 && 'measure-start', slot % 4 === 0 && 'beat-start')}>{slot % 4 === 0 ? (slot % slotsPerBar === 0 ? `Bar ${firstBar + localBar + 1}` : beatInBar) : ''}</span>;
            })}</div></div>
            {labels.map((label, index) => {
              const stringNumber = index + 1;
              const openMidi = tuning[tuning.length - stringNumber];
              return <div className="tab-row" key={`${track.id}-${lineIndex}-${stringNumber}`}><span className="string-label">{label.replace(/-?\d+$/, '')}<small>{stringNumber}</small></span><div className="tab-line" style={{ gridTemplateColumns: `repeat(${lineSlots}, minmax(0, 1fr))` }}>{Array.from({ length: lineSlots }, (_, slot) => {
                const globalSlot = lineStartSlot + slot;
                const event = eventAt.get(`${stringNumber}:${globalSlot}`);
                const fret = event ? getFretForEvent(event, track) : null;
                const selected = event?.id === selectedEventId;
                const nextSameString = event ? nextEventById.get(event.id) : null;
                const noteEndBeat = event ? nextSameString
                  ? Number(nextSameString.startBeat)
                  : Number(event.startBeat || 0) + (3 * song.bpm / 60) : 0;
                const notePlaying = Boolean(event && mode === 'play' && playing && playBeat >= Number(event.startBeat || 0) && playBeat < noteEndBeat);
                const clickCell = () => {
                  if (mode === 'play') { seek(beatsToSeconds(globalSlot / 4, song.bpm)); return; }
                  if (event) {
                    if (event.id === selectedEventId) auditionRef.current?.(track, event, undefined, 0.95, true);
                    else setSelectedEventId(event.id);
                  } else addEvent({ startBeat: globalSlot / 4, durationBeats: 0.5, string: stringNumber, pitchMidi: openMidi });
                };
                return <div key={slot} role="button" tabIndex={0} data-slot-index={globalSlot} data-string-number={stringNumber} data-event-id={event?.id || ''} className={cx('tab-cell', slot % slotsPerBar === 0 && 'bar-cell', slot % 4 === 0 && 'beat-cell', event && 'has-note', selected && 'selected', notePlaying && 'playing-note', mode === 'play' && 'play-cell')} onClick={clickCell} onKeyDown={key => { if (key.key === 'Enter' || key.key === ' ') { key.preventDefault(); clickCell(); } }} aria-label={event ? `${midiName(event.pitchMidi)}, fret ${fret}, string ${stringNumber}, beat ${globalSlot / 4 + 1}` : `String ${stringNumber}, beat ${globalSlot / 4 + 1}, ${mode === 'play' ? 'seek' : 'add note'}`} title={event ? `${midiName(event.pitchMidi)} · fret ${fret} · ${event.technique || 'normal'}` : `Beat ${globalSlot / 4 + 1} · ${mode === 'play' ? 'seek here' : 'add note'}`}>
                  {event && <span className="tab-note-label">{tabEventLabel(event, fret)}</span>}
                </div>;
              })}</div></div>;
            })}
            {isPlayheadLine && <div className="tab-system-playhead" aria-hidden="true"><i/></div>}
          </div>;
        })}
      </div>
    </div>
    <div className="tab-legend"><span><i className="legend-dot note"/> Note</span><span><i className="legend-dot selected"/> Selected note</span><span><i className="legend-dot playhead-legend"/> Playhead</span><span>{mode === 'play' ? 'Click the tab to move playback. Press Space to play / pause.' : 'Click the string to add a note. Change fret and string above; the note ends automatically at the next note on the same string.'}</span></div>
  </div>;
}

function DrumPadView({ track, song, mode, playhead, seek, playing, addEvent, selectedEventId, setSelectedEventId }) {
  const [showPads, setShowPads] = useState(false);
  const lanes = [
    { label: 'Ride', midi: 51, symbol: '×', kind: 'cymbal' },
    { label: 'Crash', midi: 49, symbol: '×', kind: 'cymbal' },
    { label: 'Open hi-hat', midi: 46, symbol: 'o', kind: 'cymbal' },
    { label: 'Closed hi-hat', midi: 42, symbol: '×', kind: 'cymbal' },
    { label: 'Tambourine', midi: 54, symbol: '×', kind: 'cymbal' },
    { label: 'Cowbell', midi: 56, symbol: '×', kind: 'cymbal' },
    { label: 'Clap', midi: 39, symbol: '●', kind: 'drum' },
    { label: 'High tom', midi: 50, symbol: '●', kind: 'drum' },
    { label: 'Mid tom', midi: 47, symbol: '●', kind: 'drum' },
    { label: 'Low tom', midi: 45, symbol: '●', kind: 'drum' },
    { label: 'Snare', midi: 38, symbol: '●', kind: 'drum' },
    { label: 'Kick', midi: 36, symbol: '●', kind: 'drum' }
  ];
  const pads = [
    ['Kick', 36, 'kick'], ['Snare', 38, 'snare'], ['Closed Hat', 42, 'hat'], ['Open Hat', 46, 'hat'],
    ['Crash', 49, 'crash'], ['Ride', 51, 'ride'], ['Low Tom', 45, 'tom'], ['Mid Tom', 47, 'tom'],
    ['High Tom', 50, 'tom'], ['Clap', 39, 'snare'], ['Tambourine', 54, 'hat'], ['Cowbell', 56, 'ride']
  ];
  const events = track.events || [];
  const playBeat = secondsToBeats(playhead, song.bpm);
  const lastBeat = Math.max(16, playBeat + 4, ...events.map(event => Number(event.startBeat || 0) + 0.25));
  const bars = Math.max(2, Math.ceil(lastBeat / 4));
  const barsPerLine = 2;
  const lineCount = Math.ceil(bars / barsPerLine);
  const slotsPerBar = 16;
  const eventAt = new Map(events.map(event => [`${Number(event.pitchMidi)}:${Math.round((event.startBeat || 0) * 4)}`, event]));
  const playheadLine = Math.max(0, Math.min(lineCount - 1, Math.floor(playBeat / (barsPerLine * 4))));
  const activeSystemRef = useRef(null);
  useEffect(() => {
    if (playing && activeSystemRef.current) activeSystemRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [playing, playheadLine]);
  return <div className="drum-card tab-card drum-notation-card">
    <div className="notation-toolbar tab-toolbar"><div className="notation-title-group"><span className="notation-label">DRUM NOTATION</span><span className="notation-meta">GM percussion · 1 row per drum</span></div><div className="tab-toolbar-actions"><span className="tab-count-meta">{events.length} hits · {bars} bars</span><button className="button button-secondary button-sm" onClick={() => setShowPads(value => !value)}>{showPads ? 'Hide pads' : 'Show drum pads'}</button></div></div>
    <div className="drum-notation tab-grid"><div className="tab-grid-inner">
      {Array.from({ length: lineCount }, (_, lineIndex) => {
        const firstBar = lineIndex * barsPerLine;
        const lineBars = Math.max(1, Math.min(barsPerLine, bars - firstBar));
        const lineSlots = lineBars * slotsPerBar;
        const lineStartSlot = firstBar * slotsPerBar;
        const isPlayheadLine = lineIndex === playheadLine;
        const playheadFraction = Math.max(0, Math.min(1, (playBeat - firstBar * 4) / (lineBars * 4)));
        return <div className="tab-system drum-system" key={lineIndex} ref={isPlayheadLine ? activeSystemRef : null} style={{ '--playhead-progress': playheadFraction }}>
          <div className="tab-system-caption"><span>Bars {firstBar + 1}–{firstBar + lineBars}</span><small>Drum staff</small></div>
          <div className="tab-ruler"><span className="string-label">BEAT</span><div className="tab-ruler-track" style={{ gridTemplateColumns: `repeat(${lineSlots}, minmax(0, 1fr))` }}>{Array.from({ length: lineSlots }, (_, slot) => {
            const localBar = Math.floor(slot / slotsPerBar);
            const beatInBar = Math.floor((slot % slotsPerBar) / 4) + 1;
            return <span key={slot} className={cx(slot % slotsPerBar === 0 && 'measure-start', slot % 4 === 0 && 'beat-start')}>{slot % 4 === 0 ? (slot % slotsPerBar === 0 ? `Bar ${firstBar + localBar + 1}` : beatInBar) : ''}</span>;
          })}</div></div>
          {lanes.map(lane => <div className={`tab-row drum-row ${lane.kind}`} key={`${lineIndex}-${lane.midi}`}><span className="string-label drum-lane-label">{lane.label}</span><div className="tab-line" style={{ gridTemplateColumns: `repeat(${lineSlots}, minmax(0, 1fr))` }}>{Array.from({ length: lineSlots }, (_, slot) => {
            const globalSlot = lineStartSlot + slot;
            const event = eventAt.get(`${lane.midi}:${globalSlot}`);
            const selected = event?.id === selectedEventId;
            const clickCell = () => {
              if (mode === 'play') { seek(beatsToSeconds(globalSlot / 4, song.bpm)); return; }
              if (event) setSelectedEventId(event.id);
              else addEvent({ pitchMidi: lane.midi, label: lane.label, startBeat: globalSlot / 4, durationBeats: 0.25, technique: 'normal' });
            };
            return <div key={slot} role="button" tabIndex={0} className={cx('tab-cell', slot % slotsPerBar === 0 && 'bar-cell', slot % 4 === 0 && 'beat-cell', event && 'has-note', selected && 'selected', mode === 'play' && 'play-cell')} onClick={clickCell} onKeyDown={key => { if (key.key === 'Enter' || key.key === ' ') { key.preventDefault(); clickCell(); } }} aria-label={`${lane.label}, beat ${globalSlot / 4 + 1}`} title={event ? `${lane.label} · beat ${globalSlot / 4 + 1}` : `Add ${lane.label} at beat ${globalSlot / 4 + 1}`}>
              {event && <span className={`tab-note-label drum-note-symbol ${lane.kind}`}>{lane.symbol}</span>}
            </div>;
          })}</div></div>)}
          {isPlayheadLine && <div className="tab-system-playhead" aria-hidden="true"><i/></div>}
        </div>;
      })}
    </div></div>
    {showPads && <div className="drum-pads">{pads.map(([label, midi, type]) => <button key={midi} className={`drum-pad ${type}`} onClick={() => addEvent({ pitchMidi: midi, label, startBeat: playBeat, durationBeats: 0.25, technique: 'normal' })}><span className="drum-pad-symbol">{label === 'Kick' ? 'BD' : label === 'Snare' ? 'SD' : label.includes('Hat') ? 'HH' : label.slice(0, 2).toUpperCase()}</span><strong>{label}</strong><small>MIDI {midi}</small></button>)}</div>}
    <div className="tab-legend"><span><i className="legend-dot note"/> Drum hit</span><span><i className="legend-dot selected"/> Selected hit</span><span><i className="legend-dot playhead-legend"/> Playhead</span><span>Click a lane to add a hit. Select a hit to edit its position or velocity.</span></div>
  </div>;
}

function PianoView({ track, song, selectedEventId, selectedEvent, setSelectedEventId, patchEvent, addEvent, deleteSelectedEvent, auditionEvent, mode, playhead, seek }) {
  const events = track.events || [];
  const playBeat = secondsToBeats(playhead, song.bpm);
  const totalBeats = Math.max(16, playBeat + 4, ...events.map(event => (event.startBeat || 0) + (event.durationBeats || 0.5)));
  return <div className="piano-card"><div className="notation-toolbar"><div><span className="notation-label">PIANO ROLL</span><span className="notation-meta">Polyphonic editor · concert pitch</span></div><span className="notation-meta">{events.length} notes · {Math.ceil(totalBeats / 4)} bars</span></div>
    {selectedEvent && <div className="inline-note-tools piano-note-tools"><strong>{midiName(selectedEvent.pitchMidi)}</strong><label>Pitch <input type="number" min="0" max="127" value={selectedEvent.pitchMidi} onChange={event => patchEvent(track.id, selectedEvent.id, { pitchMidi: Math.max(0, Math.min(127, Number(event.target.value) || 60)) })}/></label><label>Start <input type="number" min="0" step="0.125" value={selectedEvent.startBeat} onChange={event => patchEvent(track.id, selectedEvent.id, { startBeat: Math.max(0, Number(event.target.value) || 0) })}/></label><label>Length <input type="number" min="0.0625" step="0.125" value={selectedEvent.durationBeats} onChange={event => patchEvent(track.id, selectedEvent.id, { durationBeats: Math.max(0.0625, Number(event.target.value) || 0.5) })}/></label><button className="mini-action" title="Play selected note" onClick={() => auditionEvent(track, selectedEvent)}><Play size={14}/></button><button className="mini-action danger" title="Delete selected note" onClick={deleteSelectedEvent}><Trash2 size={14}/></button></div>}
    <div className="piano-roll"><div className="piano-playhead" style={{ left: `${5.5 + Math.min(1, playBeat / totalBeats) * 94.5}%` }} aria-hidden="true"/>{Array.from({ length: 48 }, (_, row) => {
      const pitch = 88 - row;
      const isBlack = [1, 3, 6, 8, 10].includes(pitch % 12);
      return <div className={`piano-roll-row ${isBlack ? 'black-key-row' : ''}`} key={row}><span>{midiName(pitch)}</span><div className="piano-roll-track" onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        const beat = Math.max(0, Math.floor(((event.clientX - bounds.left) / bounds.width) * totalBeats * 4) / 4);
        if (mode === 'play') seek(beatsToSeconds(beat, song.bpm));
        else addEvent({ pitchMidi: pitch, startBeat: beat, durationBeats: 0.5 });
      }}>{events.filter(event => Math.round(event.pitchMidi) === pitch).map(event => <button key={event.id} className={cx('piano-note-block', selectedEventId === event.id && 'selected')} style={{ left: `${Math.min(99, (event.startBeat / totalBeats) * 100)}%`, width: `${Math.max(0.7, (event.durationBeats / totalBeats) * 100)}%` }} onClick={click => { if (mode === 'play') { seek(beatsToSeconds(event.startBeat, song.bpm)); click.currentTarget.blur(); } else setSelectedEventId(event.id); }} title={`${midiName(event.pitchMidi)} · ${event.startBeat} beats`}/>)}</div></div>;
    })}</div><div className="piano-roll-footer">Beat 1 <span>Beat {Math.ceil(totalBeats / 2)}</span><span>Beat {Math.ceil(totalBeats)}</span></div><div className="piano-roll-hint">{mode === 'play' ? 'Click a time position to move the green playhead. Press Space to continue.' : 'Click the grid to add a note. Select a note to edit its pitch, start and length above.'}</div></div>;
}

function VocalsPanel({ track, patchTrack }) {
  return <div className="vocals-card"><div className="vocals-wave"><AudioWaveform size={35}/><div>{Array.from({ length: 54 }, (_, i) => <i key={i} style={{ height: `${9 + Math.abs(Math.sin(i * 0.58)) * 50 + Math.abs(Math.sin(i * 0.14)) * 25}%` }}/>)}</div></div><h3>Vocal stem</h3><p>Import a separated vocal track above. Lyrics are edited in the Chords & Lyrics tab.</p><label className="inline-check"><input type="checkbox" checked={track.visible !== false} onChange={event => patchTrack(track.id, { visible: event.target.checked })}/> Show this track in the arrangement</label></div>;
}

function EventInspector({ track, event, patchEvent, deleteEvent, audition, song }) {
  const info = getTrackInfo(track);
  const isGuitar = info.type === 'guitar' || info.type === 'bass';
  const update = (patch) => patchEvent(track.id, event.id, patch);
  return <div className="event-inspector"><div className="inspector-heading"><div><div className="eyebrow">SELECTED EVENT</div><h3>{track.instrumentId === 'drums' ? event.label || 'Drum hit' : midiName(event.pitchMidi)}</h3></div><div className="inspector-actions"><button className="icon-button" onClick={audition} title="Audition this note"><Volume2 size={16}/></button><button className="icon-button danger-hover" onClick={deleteEvent} title="Delete event"><Trash2 size={16}/></button></div></div>
    <div className="inspector-grid">
      <label>Start (beats)<input type="number" min="0" step="0.125" value={event.startBeat} onChange={input => update({ startBeat: Math.max(0, Number(input.target.value) || 0) })}/></label>
      <label>Duration (beats)<input type="number" min="0.0625" step="0.125" value={event.durationBeats} onChange={input => update({ durationBeats: Math.max(0.0625, Number(input.target.value) || 0.5) })}/></label>
      {track.instrumentId === 'drums' ? <label>Drum label<input value={event.label || ''} onChange={input => update({ label: input.target.value })}/></label> : <label>Pitch (MIDI)<input type="number" min="0" max="127" value={event.pitchMidi} onChange={input => update({ pitchMidi: Math.max(0, Math.min(127, Number(input.target.value) || 60)) })}/></label>}
      {isGuitar && <label>String (1 = highest)<select value={event.string || 1} onChange={input => update({ string: Number(input.target.value) })}>{Array.from({ length: track.tuning?.length || 6 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</select></label>}
      {isGuitar && <label>Fret<input type="number" min="0" max="36" value={getFretForEvent(event, track) ?? 0} onChange={input => { const stringNumber = Number(event.string || 1); const open = track.tuning?.[track.tuning.length - stringNumber] ?? 64; update({ pitchMidi: open + Math.max(0, Number(input.target.value) || 0) }); }}/></label>}
      <label>Velocity<input type="number" min="0.05" max="1" step="0.05" value={event.velocity ?? 0.85} onChange={input => update({ velocity: Math.max(0.05, Math.min(1, Number(input.target.value) || 0.85)) })}/></label>
      {isGuitar && <label>Articulation<select value={event.technique || 'normal'} onChange={input => update({ technique: input.target.value })}>{TECHNIQUES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>}
      {(event.technique === 'bend' || event.technique === 'bend-release' || event.technique === 'pre-bend') && <label>Bend amount (semitones)<input type="number" min="0.5" max="4" step="0.5" value={event.bendSemitones || 2} onChange={input => update({ bendSemitones: Number(input.target.value) || 2 })}/></label>}
      {(event.technique === 'slide-up' || event.technique === 'slide-down') && <label>Slide range (semitones)<input type="number" min="1" max="12" step="1" value={event.slideSemitones || 2} onChange={input => update({ slideSemitones: Number(input.target.value) || 2 })}/></label>}
    </div>
    <div className="inspector-foot"><span>{event.confidence == null ? 'Manually entered event' : `Analysis confidence: ${Math.round(event.confidence * 100)}% · verify by ear`}</span><button className="button button-primary button-sm" onClick={audition}><Play size={13} fill="currentColor"/> Play note</button></div>
  </div>;
}

function LyricsEditor({ song, patchSong, addChord }) {
  const [newChord, setNewChord] = useState('Am');
  const [newChordBeat, setNewChordBeat] = useState('0');
  return <div className="secondary-panel"><div className="panel-heading"><div><div className="eyebrow">SONG SHEET</div><h2>Chords & lyrics</h2><p>Keep a simple lead sheet alongside the instrument tracks.</p></div><span className="status-chip">Lead sheet</span></div>
    <div className="lead-sheet-meta"><label>Key<input value={song.key || ''} onChange={event => patchSong({ key: event.target.value })} placeholder="A minor"/></label><label>Time signature<select value={song.timeSignature || '4/4'} onChange={event => patchSong({ timeSignature: event.target.value })}><option>4/4</option><option>3/4</option><option>6/8</option><option>5/4</option><option>7/8</option></select></label><label>BPM<input type="number" min="30" max="300" value={song.bpm} onChange={event => patchSong({ bpm: Math.max(30, Number(event.target.value) || 120) })}/></label></div>
    <div className="chord-tool"><div><strong>Chord palette</strong><span>Insert chord symbols into the lead sheet.</span></div><div className="chord-add"><input value={newChord} onChange={event => setNewChord(event.target.value)} onKeyDown={event => event.key === 'Enter' && newChord.trim() && (addChord(newChord.trim(), Number(newChordBeat) || 0), setNewChord(''))}/><input aria-label="Chord start beat" type="number" min="0" step="0.25" value={newChordBeat} onChange={event => setNewChordBeat(event.target.value)}/><button className="button button-secondary button-sm" onClick={() => { if (newChord.trim()) { addChord(newChord.trim(), Number(newChordBeat) || 0); setNewChord(''); } }}><Plus size={14}/> Add chord</button></div></div>
    <div className="chord-list">{(song.chords || []).length === 0 ? <span className="subtle-caption">No chords added yet.</span> : song.chords.map((chord, index) => <div className="chord-pill" key={chord.id || index}><input value={chord.name} aria-label="Chord name" onChange={event => patchSong({ chords: song.chords.map(item => item.id === chord.id ? { ...item, name: event.target.value } : item) })}/><span>Beat</span><input type="number" min="0" step="0.25" value={chord.beat ?? 0} onChange={event => patchSong({ chords: song.chords.map(item => item.id === chord.id ? { ...item, beat: Math.max(0, Number(event.target.value) || 0) } : item) })}/><button onClick={() => patchSong({ chords: song.chords.filter(item => item.id !== chord.id) })}><X size={12}/></button></div>)}</div>
    <label className="lyrics-label">Lyrics / chord chart<textarea rows="18" value={song.lyrics || ''} onChange={event => patchSong({ lyrics: event.target.value })} placeholder={'[Verse 1]\nAm                 F\nWrite your lyrics here…\n\n[Chorus]\nC                  G\nAdd chord names above each lyric line.'}/></label>
    <div className="muted-hint">Tip: Keep chord symbols in the text for now; timed chord events can be added in a later notation pass.</div>
  </div>;
}
function Mixer({ song, patchTrack, audioUrls }) {
  return <div className="secondary-panel"><div className="panel-heading"><div><div className="eyebrow">ARRANGEMENT MIX</div><h2>Track mixer</h2><p>Balance generated instrument playback and your imported stems.</p></div></div><div className="mixer-list">{song.tracks.map(track => <div className="mixer-channel" key={track.id}><div className={`mixer-icon ${getTrackInfo(track).color}`}><InstrumentIcon id={track.instrumentId} size={17}/></div><div className="mixer-name"><strong>{track.name}</strong><span>{audioUrls[track.id] ? track.audioName || 'Audio stem' : `${track.events.length} notation events`}</span></div><button className={cx('icon-button', track.muted && 'is-muted')} title={track.muted ? 'Unmute' : 'Mute'} onClick={() => patchTrack(track.id, { muted: !track.muted })}>{track.muted ? <VolumeX size={16}/> : <Volume2 size={16}/>}</button><button className={cx('solo-button', track.solo && 'active')} onClick={() => patchTrack(track.id, { solo: !track.solo })} title="Solo track">S</button><div className="source-toggle-group"><button className={cx('source-toggle', track.stemMuted && 'off')} onClick={() => patchTrack(track.id, { stemMuted: !track.stemMuted })} title={track.stemMuted ? 'Enable imported audio stem' : 'Mute imported audio stem'} disabled={!audioUrls[track.id]}>Stem</button><button className={cx('source-toggle', track.notesMuted && 'off')} onClick={() => patchTrack(track.id, { notesMuted: !track.notesMuted })} title={track.notesMuted ? 'Enable generated notes' : 'Mute generated notes'} disabled={track.instrumentId === 'vocals'}>Notes</button></div><div className="channel-volume"><input type="range" min="0" max="1" step="0.01" value={track.volume ?? 0.85} onChange={event => patchTrack(track.id, { volume: Number(event.target.value) })}/><span>{Math.round((track.volume ?? 0.85) * 100)}%</span></div><div className="channel-source">{audioUrls[track.id] ? <span className="source-available"><i/> Stem ready</span> : <span>Internal sound</span>}</div></div>)}</div><div className="mixer-tip"><Volume1 size={15}/> Mute disables a whole track. Stem and Notes independently control the imported recording and generated notation; Solo isolates the track.</div></div>;
}

function VideoPanel({ song, patchSong, seek, songYoutube, playhead, playing, togglePlayback, youtubeMuted, setYoutubeMuted }) {
  const [urlDraft, setUrlDraft] = useState(song.youtubeUrl || '');
  useEffect(() => setUrlDraft(song.youtubeUrl || ''), [song.youtubeUrl]);
  return <div className="secondary-panel video-panel"><div className="panel-heading"><div><div className="eyebrow">REFERENCE PLAYER</div><h2>Video & sync</h2><p>Link the original performance and seek it from the Mi-Chords timeline.</p></div><span className="status-chip">YouTube embed</span></div>
    <div className="video-link-row"><input value={urlDraft} onChange={event => setUrlDraft(event.target.value)} placeholder="Paste a YouTube URL…"/><button className="button button-primary" onClick={() => patchSong({ youtubeUrl: urlDraft })}><Check size={15}/> Save link</button></div>
    {songYoutube ? <div className="video-reference-note"><Youtube size={19}/><span>The original video is pinned above the editor transport so it remains visible while you work. It is synchronized when you seek or start playback.</span></div> : <div className="video-placeholder"><Youtube size={34}/><strong>No video linked</strong><span>Add a YouTube URL above. The player will remain visible while editing.</span></div>}
    {songYoutube && <label className="inline-check video-mute-control"><input type="checkbox" checked={youtubeMuted} onChange={event => setYoutubeMuted(event.target.checked)}/> Mute original video audio</label>}
    <div className="video-sync-row"><div><strong>Timeline position</strong><span>{fmtTime(playhead)}</span></div><div className="video-sync-actions"><button className="button button-secondary button-sm" onClick={() => seek(0)}><RefreshCw size={14}/> Go to start</button><button className="button button-primary button-sm" onClick={togglePlayback}>{playing ? <Pause size={14}/> : <Play size={14}/>} {playing ? 'Pause project' : 'Play project'}</button></div></div>
    <div className="muted-hint">The embedded player is a reference. Browser and YouTube policies may restrict autoplay or continuous background playback. Mi-Chords does not extract audio from the video.</div>
  </div>;
}

function AnalysisPanel({ track, runAnalysis, analysisMessage, busy, analysisMode, setAnalysisMode, apiUrl, setApiUrl, apiState, checkApi }) {
  const supportsAnalysis = track?.instrumentId !== 'vocals';
  return <div className="secondary-panel analysis-panel"><div className="panel-heading"><div><div className="eyebrow">AUDIO TO NOTATION</div><h2>Analysis workspace</h2><p>Analyze the separated stem attached to the selected track.</p></div><span className={cx('connection-chip', apiState)}><i/>{apiState === 'online' ? 'API connected' : apiState === 'checking' ? 'Checking…' : 'API not checked'}</span></div>
    <div className="analysis-target"><div className={`analysis-instrument ${getTrackInfo(track).color}`}><InstrumentIcon id={track.instrumentId} size={23}/></div><div><strong>{track.name}</strong><span>{track.audioName || 'No audio stem imported'}</span></div><span className={track.audioAssetId ? 'attached-check' : 'pending-check'}>{track.audioAssetId ? <Check size={15}/> : <AudioLines size={15}/>}</span></div>
    <div className="analysis-flow"><div className="analysis-flow-step done"><span>1</span><div><strong>Import a separated stem</strong><small>Use your external stem-separation tool and attach one instrument per track.</small></div></div><div className="analysis-flow-step done"><span>2</span><div><strong>Prepare clean audio</strong><small>The browser converts supported audio to mono 22.05 kHz WAV for the API.</small></div></div><div className="analysis-flow-step"><span>3</span><div><strong>Generate a draft</strong><small>Candidate events are added to the editable notation track.</small></div></div><div className="analysis-flow-step"><span>4</span><div><strong>Check and correct</strong><small>Audition notes, adjust timing and pitches, then save the project archive.</small></div></div></div>
    <div className="analysis-options"><label>Result handling<select value={analysisMode} onChange={event => setAnalysisMode(event.target.value)}><option value="append">Append candidates to existing notes</option><option value="replace">Replace current notes with candidates</option></select></label><div className="analysis-disclaimer"><CircleHelp size={15}/><span>The included API currently returns a lightweight spectral draft, not a trained instrument-specific AI transcription. Results are suggestions and must be checked. It is not expected to solve fast shredding, bends or polyphonic separation accurately yet.</span></div><button className="button button-primary analysis-run" disabled={busy || !track.audioAssetId || !apiUrl || !supportsAnalysis} onClick={runAnalysis}>{busy ? <><LoaderCircle size={16} className="spin"/> Analyzing…</> : <><Sparkles size={16}/> Generate analysis draft</>}</button>{!supportsAnalysis && <div className="muted-hint">Vocal track storage and playback are supported. Automatic lyric transcription is not included in this backend draft.</div>}{analysisMessage && <div className="analysis-result">{analysisMessage}</div>}</div>
    <div className="api-quick-config"><div><strong>Render API</strong><span>Configure the backend URL in Settings if it has not been set.</span></div><span>{apiUrl || 'Not configured'}</span></div>
  </div>;
}

function SongSettings({ song, track, patchSong, patchTrack, transposeSong }) {
  const guitarTrack = track && (track.instrumentId.includes('guitar') || track.instrumentId === 'bass');
  const tuningPresets = track?.instrumentId === 'bass' ? BASS_TUNINGS : GUITAR_TUNINGS;
  const [customTuning, setCustomTuning] = useState((track?.tuning || []).map(midiName).join(' '));
  const [tuningMessage, setTuningMessage] = useState('');
  useEffect(() => {
    setCustomTuning((track?.tuning || []).map(midiName).join(' '));
    setTuningMessage('');
  }, [track?.id]);
  const updateTuning = (name) => {
    const tuning = tuningPresets[name] || track.tuning;
    patchTrack(track.id, { tuningName: name, tuning: [...tuning] });
    setCustomTuning(tuning.map(midiName).join(' '));
    setTuningMessage('');
  };
  const applyCustomTuning = () => {
    try {
      const tuning = parseTuningText(customTuning);
      if (track.instrumentId.includes('guitar') && tuning.length < 6) throw new Error('Guitar tuning must contain at least 6 strings.');
      patchTrack(track.id, { tuningName: 'Custom', tuning });
      setTuningMessage('Custom tuning applied. Existing note pitches are preserved; fret positions are recalculated.');
    } catch (error) { setTuningMessage(error.message); }
  };
  return <div className="secondary-panel settings-panel"><div className="panel-heading"><div><div className="eyebrow">PROJECT CONFIGURATION</div><h2>Song settings</h2><p>Key, tuning, tempo and transposition affect the notation and playback.</p></div></div>
    <div className="settings-card"><h3>Song information</h3><div className="settings-grid"><label>Song title<input value={song.title} onChange={event => patchSong({ title: event.target.value })}/></label><label>Artist / band<input value={song.artist} onChange={event => patchSong({ artist: event.target.value })}/></label><label>Key<input value={song.key || ''} onChange={event => patchSong({ key: event.target.value })}/></label><label>Tempo (BPM)<input type="number" min="30" max="300" value={song.bpm} onChange={event => patchSong({ bpm: Math.max(30, Math.min(300, Number(event.target.value) || 120)) })}/></label><label>Time signature<select value={song.timeSignature} onChange={event => patchSong({ timeSignature: event.target.value })}>{['4/4','3/4','6/8','5/4','7/8','12/8'].map(value => <option key={value}>{value}</option>)}</select></label><label>Manual project length (seconds)<input type="number" min="0" max="7200" step="1" value={song.duration || ''} placeholder="Auto from stems / YouTube" onChange={event => patchSong({ duration: Math.max(0, Number(event.target.value) || 0) })}/></label></div><div className="muted-hint">Playback length follows the longest imported stem, linked YouTube video, or note event. Set a manual length only if automatic video duration is unavailable.</div></div>
    <div className="settings-card"><h3>Track tuning</h3>{guitarTrack ? <><div className="settings-grid"><label>Selected track<select value={track.id} onChange={event => { const target = song.tracks.find(item => item.id === event.target.value); if (target) window.dispatchEvent(new CustomEvent('mi-chords-select-track', { detail: target.id })); }}>{song.tracks.filter(item => item.instrumentId.includes('guitar') || item.instrumentId === 'bass').map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Tuning preset<select value={track.tuningName || (track.instrumentId === 'bass' ? 'Standard Bass' : 'Standard E')} onChange={event => updateTuning(event.target.value)}><option value="Custom">Custom</option>{Object.keys(tuningPresets).map(name => <option key={name}>{name}</option>)}</select></label></div><div className="custom-tuning-row"><label>Custom tuning · lowest string to highest<input value={customTuning} onChange={event => setCustomTuning(event.target.value)} placeholder="E2 A2 D3 G3 B3 E4"/></label><button className="button button-secondary button-sm" onClick={applyCustomTuning}>Apply custom tuning</button></div>{tuningMessage && <div className="muted-hint">{tuningMessage}</div>}</> : <div className="muted-hint">Select a guitar or bass track in the track list to edit its tuning. Tuning is stored separately for each track.</div>}<div className="tuning-display">{(track?.tuning || GUITAR_TUNINGS['Standard E']).slice().reverse().map((midi, index) => <span key={index}>{midiName(midi)}</span>)}</div></div>
    <div className="settings-card"><h3>Transpose the arrangement</h3><p>Transposition changes the sounding pitch of every note event and chord symbol. It does not merely rename fret numbers.</p><div className="transpose-controls"><button className="button button-secondary" onClick={() => transposeSong(-1)}><ArrowDown size={15}/> -1 semitone</button><strong>{song.transpose > 0 ? '+' : ''}{song.transpose || 0} semitones</strong><button className="button button-secondary" onClick={() => transposeSong(1)}>+1 semitone <ArrowDown className="transpose-up" size={15}/></button><button className="button button-quiet" onClick={() => song.transpose && transposeSong(-song.transpose)}>Reset</button></div></div>
  </div>;
}

function SettingsView({ apiUrl, setApiUrl, apiState, checkApi, theme, setTheme }) {
  const [draft, setDraft] = useState(apiUrl);
  useEffect(() => setDraft(apiUrl), [apiUrl]);
  return <div className="page-wrap preferences-page"><div className="page-heading-row"><div><div className="eyebrow">PREFERENCES</div><h1>Settings</h1><p className="page-subtitle">Connect the analysis service and adjust the workspace.</p></div></div>
    <div className="preferences-grid"><section className="preference-card"><div className="preference-card-icon"><Radio size={19}/></div><div className="preference-card-content"><h2>Analysis backend</h2><p>Point the frontend to your private FastAPI service on Render.</p><label>Render service URL<input value={draft} onChange={event => setDraft(event.target.value)} placeholder="https://your-service.onrender.com"/></label><div className="preference-actions"><button className="button button-primary button-sm" onClick={() => { setApiUrl(draft); localStorage.setItem('mi-chords-api-url', draft.trim().replace(/\/$/, '')); }}>Save URL</button><button className="button button-secondary button-sm" onClick={checkApi}><Activity size={14}/> Test connection</button><span className={cx('connection-chip', apiState)}><i/>{apiState === 'online' ? 'Connected' : apiState === 'checking' ? 'Checking' : apiState === 'offline' ? 'Offline' : 'Not tested'}</span></div></div></section>
    <section className="preference-card"><div className="preference-card-icon"><Sun size={19}/></div><div className="preference-card-content"><h2>Appearance</h2><p>Choose the workspace colour scheme.</p><div className="theme-choice-row"><button className={cx('theme-choice', theme === 'dark' && 'selected')} onClick={() => setTheme('dark')}><Moon size={17}/><span>Dark</span>{theme === 'dark' && <Check size={14}/>}</button><button className={cx('theme-choice', theme === 'light' && 'selected')} onClick={() => setTheme('light')}><Sun size={17}/><span>Light</span>{theme === 'light' && <Check size={14}/>}</button></div></div></section>
    <section className="preference-card full"><div className="preference-card-icon"><DatabaseIcon/></div><div className="preference-card-content"><h2>Project storage</h2><p>Mi-Chords uses IndexedDB in this browser for editable projects and imported audio. No account or separate datastore is required.</p><div className="storage-points"><span><Check size={14}/> Offline-friendly project editing</span><span><Check size={14}/> Export/import .michords archives</span><span><Check size={14}/> Optional static shared library in the frontend repository</span><span><AlertSmall/> Clearing browser site data can remove local projects. Keep exported backups.</span></div></div></section></div>
  </div>;
}
function DatabaseIcon() { return <Library size={19}/>; }
function AlertSmall() { return <CircleHelp size={14}/>; }

function Modal({ title, subtitle, onClose, children }) {
  return <div className="modal-scrim" onMouseDown={event => event.target === event.currentTarget && onClose()}><div className="modal-card"><div className="modal-heading"><div><h2>{title}</h2><p>{subtitle}</p></div><button className="icon-button" onClick={onClose}><X size={17}/></button></div>{children}</div></div>;
}

export default App;
