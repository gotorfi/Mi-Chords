import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowLeft, AudioLines, AudioWaveform, BookOpen,
  Check, ChevronRight, CircleHelp, Download, FileText, FileUp, Library,
  LoaderCircle, Moon, Music2, Pause, Play, Plus, Radio, RefreshCw, Save, Search,
  Settings2, SlidersHorizontal, Sparkles, Sun, Trash2, Upload, Volume1, Volume2, VolumeX, X, Youtube
} from 'lucide-react';
import {
  createEvent, createSong, createTrack, findPositionForMidi, getFretForEvent, getTrackInfo,
  BASS_TUNINGS, GUITAR_TUNINGS, INSTRUMENTS, midiName, TECHNIQUES, transposeChordName,
  beatsToSeconds, parseTuningText, secondsToBeats
} from './lib/music';
import {
  buildStaticLibrary, deleteSong, exportSong, getAsset, importSongArchive,
  listSongs, removeAsset, saveImportedAudioToTrack, saveSong
} from './lib/storage';
import { playDrumHit, playMidiNote, setMasterVolume, stopAllNotes, toAnalysisWav } from './lib/audio';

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
  const [masterVolume, setMasterVolumeState] = useState(0.8);
  const [notesMuted, setNotesMuted] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [analysisMessage, setAnalysisMessage] = useState('');
  const [analysisMode, setAnalysisMode] = useState('append');
  const [staticLoading, setStaticLoading] = useState('');
  const fileImportRef = useRef(null);
  const audioImportRef = useRef(null);
  const timerRef = useRef(null);
  const noteTimersRef = useRef([]);
  const audioInstancesRef = useRef({});
  const videoRef = useRef(null);
  const playheadRef = useRef(0);
  const playClockRef = useRef({ startedAt: 0, offset: 0 });
  const playbackFlagsRef = useRef({ song: null, notesMuted: false });
  const auditionEventRef = useRef(null);

  const selectedTrack = song?.tracks?.find(track => track.id === selectedTrackId) || song?.tracks?.[0] || null;
  const selectedEvent = selectedTrack?.events?.find(event => event.id === selectedEventId) || null;
  const durationSeconds = useMemo(() => {
    if (!song) return 0;
    const noteEnd = Math.max(0, ...song.tracks.flatMap(track => (track.events || []).map(event => beatsToSeconds((event.startBeat || 0) + (event.durationBeats || 0), song.bpm))));
    const audioEnd = Math.max(0, ...song.tracks.map(track => Number(track.audioDuration || 0)));
    return Math.max(song.duration || 0, noteEnd, audioEnd, 1);
  }, [song]);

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

  const deleteSelectedEvent = () => {
    if (!selectedTrack || !selectedEvent) return;
    patchTrack(selectedTrack.id, { events: selectedTrack.events.filter(event => event.id !== selectedEvent.id) });
    setSelectedEventId(null);
  };

  const auditionEvent = (track, event) => {
    if (track.instrumentId === 'vocals' || notesMuted) return;
    if (track.instrumentId === 'drums') { playDrumHit(event.pitchMidi || 36, event.velocity || 0.85, track.volume ?? 0.85); return; }
    playMidiNote({
      midi: event.pitchMidi || 60,
      duration: beatsToSeconds(event.durationBeats || 0.5, song?.bpm || 120),
      velocity: event.velocity || 0.85,
      sound: track.sound || 'overdrive',
      technique: event.technique || 'normal',
      bendSemitones: event.bendSemitones || 2,
      slideSemitones: event.slideSemitones || 2,
      effects: track.effects || {},
      volume: track.volume ?? 0.85
    });
  };
  playbackFlagsRef.current = { song, notesMuted };
  auditionEventRef.current = auditionEvent;

  const seek = (seconds) => {
    const target = Math.max(0, Math.min(durationSeconds, Number(seconds)));
    const resumeAfterSeek = playing;
    if (resumeAfterSeek) stopPlayback();
    setPlayhead(target); playheadRef.current = target;
    if (videoRef.current?.contentWindow) {
      videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [target, true] }), '*');
    }
    Object.entries(audioInstancesRef.current).forEach(([trackId, audio]) => {
      try { audio.currentTime = target; } catch { /* metadata not ready */ }
    });
    if (resumeAfterSeek) window.setTimeout(() => startPlayback(true), 0);
  };

  const stopPlayback = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
    noteTimersRef.current.forEach(timer => window.clearTimeout(timer));
    noteTimersRef.current = [];
    Object.values(audioInstancesRef.current).forEach(audio => audio.pause());
    if (videoRef.current?.contentWindow) {
      videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), '*');
    }
    stopAllNotes();
    setPlaying(false);
  }, []);

  const startPlayback = (force = false) => {
    if (!song || (playing && !force)) return;
    stopPlayback();
    const startAt = playheadRef.current;
    const soloTracks = song.tracks.filter(track => track.solo && !track.muted);
    const activeTracks = song.tracks.filter(track => !track.muted && (!soloTracks.length || track.solo));
    activeTracks.forEach(track => {
      if (track.instrumentId === 'vocals' || track.notesMuted || notesMuted) return;
      track.events.forEach(event => {
        const eventTime = beatsToSeconds(event.startBeat || 0, song.bpm);
        if (eventTime < startAt - 0.02) return;
        const delay = Math.max(0, (eventTime - startAt) * 1000);
        const timer = window.setTimeout(() => {
          const latest = playbackFlagsRef.current;
          const currentTrack = latest.song?.tracks.find(item => item.id === track.id);
          const currentSoloTracks = latest.song?.tracks.filter(item => item.solo && !item.muted) || [];
          if (!currentTrack || currentTrack.muted || currentTrack.notesMuted || latest.notesMuted || (currentSoloTracks.length && !currentTrack.solo)) return;
          auditionEventRef.current?.(currentTrack, event);
        }, delay);
        noteTimersRef.current.push(timer);
      });
    });
    const iframe = videoRef.current;
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [startAt, true] }), '*');
      iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
    }
    setPlaying(true);
    playClockRef.current = { startedAt: performance.now(), offset: startAt };
    timerRef.current = window.setInterval(() => {
      const next = playClockRef.current.offset + (performance.now() - playClockRef.current.startedAt) / 1000;
      playheadRef.current = next;
      setPlayhead(next);
      if (next >= durationSeconds) stopPlayback();
    }, 40);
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
    <div className="app-shell" data-theme={theme}>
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
          <div className="side-divider"/>
          <div className="side-section-label">INSTRUMENTS</div>
          {INSTRUMENTS.map((instrument) => <button key={instrument.id} className={cx('nav-item', view === 'editor' && selectedTrack?.instrumentId === instrument.id && 'active-soft')} onClick={() => { if (song) { setSelectedTrackId(song.tracks.find(track => track.instrumentId === instrument.id)?.id); setActiveTab('track'); setView('editor'); } }} disabled={!song}><InstrumentIcon id={instrument.id} size={16}/>{instrument.name}</button>)}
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
            transposeSong={transposeSong} playhead={playhead} seek={seek} videoRef={videoRef}
            playing={playing} togglePlayback={togglePlayback} durationSeconds={durationSeconds}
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
  const { song, track, selectedEvent, selectedEventId, setSelectedEventId, patchSong, patchTrack, patchEvent, addEvent, deleteSelectedEvent, addTrack, removeTrack, auditionEvent, audioUrl, attachAudio, activeTab, setActiveTab, runAnalysis, analysisMessage, busy, analysisMode, setAnalysisMode, apiUrl, setApiUrl, apiState, checkApi, transposeSong, playhead, seek, videoRef, playing, togglePlayback, durationSeconds, audioUrls, masterVolume, setMasterVolume, notesMuted, setNotesMuted, addChord } = props;
  const songYoutube = youtubeId(song.youtubeUrl);
  const [youtubeMuted, setYoutubeMuted] = useState(false);
  useEffect(() => setYoutubeMuted(false), [song.id]);
  useEffect(() => {
    if (videoRef.current?.contentWindow) {
      const command = youtubeMuted ? 'mute' : 'unMute';
      videoRef.current.contentWindow.postMessage(JSON.stringify({ event: 'command', func: command, args: [] }), '*');
    }
  }, [youtubeMuted, songYoutube, videoRef]);
  const tabs = [
    ['track', 'Track editor', FileText], ['lyrics', 'Chords & lyrics', BookOpen], ['mix', 'Track mixer', SlidersHorizontal],
    ['video', 'Video & sync', Youtube], ['analysis', 'Audio analysis', Sparkles], ['settings', 'Song settings', Settings2]
  ];
  return <div className="editor-layout">
    <div className="editor-topline"><button className="back-link" onClick={() => window.dispatchEvent(new CustomEvent('mi-chords-library'))}><ArrowLeft size={15}/> Library</button><div className="song-title-edit"><input value={song.title} onChange={event => patchSong({ title: event.target.value })} aria-label="Song title"/><span>by</span><input value={song.artist} onChange={event => patchSong({ artist: event.target.value })} aria-label="Artist"/></div><div className="save-state"><span className="save-dot"/> Auto-saved locally</div></div>
    <div className="editor-tabs">{tabs.map(([id, label, Icon]) => <button key={id} className={cx('editor-tab', activeTab === id && 'active')} onClick={() => setActiveTab(id)}><Icon size={15}/>{label}</button>)}</div>
    <div className="transport-bar">
      <div className="transport-main"><button className="transport-play" onClick={togglePlayback}>{playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}</button><div className="transport-time"><strong>{fmtTime(playhead)}</strong><span>/ {fmtTime(durationSeconds)}</span></div><input aria-label="Playback position" type="range" min="0" max={Math.max(1, durationSeconds)} step="0.01" value={Math.min(playhead, durationSeconds)} onChange={event => seek(Number(event.target.value))} className="transport-range"/><div className="transport-tempo"><span>BPM</span><input type="number" min="30" max="300" value={song.bpm} onChange={event => patchSong({ bpm: Math.max(30, Math.min(300, Number(event.target.value) || 120)) })}/></div><div className="transport-volume"><Volume2 size={15}/><input type="range" min="0" max="1" step="0.01" value={masterVolume} onChange={event => setMasterVolume(Number(event.target.value))}/></div><button className={cx('generated-audio-toggle', notesMuted && 'muted')} title={notesMuted ? 'Enable generated notes' : 'Mute generated notes'} onClick={() => setNotesMuted(!notesMuted)}>{notesMuted ? <VolumeX size={14}/> : <Volume2 size={14}/>} Notes {notesMuted ? 'off' : 'on'}</button></div>
      <div className="transport-tags"><span>{song.key || 'C'} key</span><span>{song.timeSignature || '4/4'}</span><span>{song.tracks.filter(row => row.audioAssetId).length} audio stems</span></div>
    </div>
    {songYoutube && <div className="reference-player-strip"><div className="reference-player-frame"><iframe ref={videoRef} title="Original song reference" src={`https://www.youtube.com/embed/${songYoutube}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen onLoad={() => videoRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func: youtubeMuted ? 'mute' : 'unMute', args: [] }), '*')}/></div><div className="reference-player-copy"><div className="eyebrow">ORIGINAL REFERENCE</div><strong>Video stays available while you edit</strong><span>Seeking in the project timeline also seeks this player.</span><label className="inline-check"><input type="checkbox" checked={youtubeMuted} onChange={event => setYoutubeMuted(event.target.checked)}/> Mute original video audio</label></div></div>}
    <div className="editor-body">
      <div className="track-rail"><div className="track-rail-heading"><span>TRACKS</span><span>{song.tracks.length}</span></div>
        {song.tracks.map(item => <button key={item.id} onClick={() => { window.dispatchEvent(new CustomEvent('mi-chords-select-track', { detail: item.id })); setActiveTab('track'); }} className={cx('track-rail-item', track?.id === item.id && 'selected')}><span className={`track-mark ${getTrackInfo(item).color}`}>{<InstrumentIcon id={item.instrumentId} size={15}/>}</span><span className="track-rail-name"><strong>{item.name}</strong><small>{item.events?.length || 0} notes{item.audioAssetId ? ' · audio' : ''}</small></span><span className={cx('track-state-dot', item.audioAssetId && 'has-audio')}/></button>)}
        <div className="add-track-control"><Plus size={14}/><select value="" aria-label="Add instrument track" onChange={event => { if (event.target.value) addTrack(event.target.value); }}><option value="">Add instrument track…</option>{INSTRUMENTS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      </div>
      <div className="editor-panel">
        {activeTab === 'track' && track && <TrackEditor track={track} song={song} removeTrack={removeTrack} selectedEvent={selectedEvent} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId} patchTrack={patchTrack} patchEvent={patchEvent} addEvent={addEvent} deleteSelectedEvent={deleteSelectedEvent} auditionEvent={auditionEvent} audioUrl={audioUrl} attachAudio={attachAudio} playhead={playhead}/>}
        {activeTab === 'lyrics' && <LyricsEditor song={song} patchSong={patchSong} addChord={addChord}/>}
        {activeTab === 'mix' && <Mixer song={song} patchTrack={patchTrack} audioUrls={audioUrls}/>}
        {activeTab === 'video' && <VideoPanel song={song} patchSong={patchSong} seek={seek} songYoutube={songYoutube} playhead={playhead} playing={playing} togglePlayback={togglePlayback} youtubeMuted={youtubeMuted} setYoutubeMuted={setYoutubeMuted}/>} 
        {activeTab === 'analysis' && <AnalysisPanel track={track} runAnalysis={runAnalysis} analysisMessage={analysisMessage} busy={busy} analysisMode={analysisMode} setAnalysisMode={setAnalysisMode} apiUrl={apiUrl} setApiUrl={setApiUrl} apiState={apiState} checkApi={checkApi}/>}
        {activeTab === 'settings' && <SongSettings song={song} track={track} patchSong={patchSong} patchTrack={patchTrack} transposeSong={transposeSong}/>}
      </div>
    </div>
  </div>;
}

function TrackEditor({ track, song, selectedEvent, selectedEventId, setSelectedEventId, patchTrack, patchEvent, addEvent, deleteSelectedEvent, removeTrack, auditionEvent, audioUrl, attachAudio, playhead }) {
  const info = getTrackInfo(track);
  const isGuitar = info.type === 'guitar' || info.type === 'bass';
  const orderedEvents = [...(track.events || [])].sort((a, b) => a.startBeat - b.startBeat);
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
    <div className="track-heading"><div className={`track-large-icon ${info.color}`}><InstrumentIcon id={track.instrumentId} size={22}/></div><div className="track-heading-copy"><div className="eyebrow">{info.notation.toUpperCase()} TRACK</div><input className="track-name-input" value={track.name} onChange={event => patchTrack(track.id, { name: event.target.value })} aria-label="Track name"/><p>{info.type === 'audio' ? 'Audio stem and lyric reference' : info.type === 'drums' ? 'Percussion events and MIDI-style drum notation' : info.type === 'keys' ? 'Polyphonic note editor' : 'String, fret and articulation editor'}</p></div><div className="track-heading-actions"><button className="button button-secondary button-sm" onClick={attachAudio}><Upload size={14}/> {track.audioAssetId ? 'Replace stem' : 'Import stem'}</button>{track.instrumentId === 'riff-guitar' && <button className="button button-secondary button-sm" onClick={addPowerChord}><Plus size={14}/> Power chord</button>}<button className="button button-primary button-sm" onClick={() => addEvent()} disabled={info.type === 'audio'}><Plus size={14}/> Add {info.type === 'drums' ? 'hit' : 'note'}</button><button className="icon-button danger-hover" title="Remove this track" onClick={() => removeTrack(track.id)}><Trash2 size={15}/></button></div></div>
    {(info.type === 'guitar' || info.type === 'bass' || info.type === 'keys') && <PedalBoard track={track} patchTrack={patchTrack}/>}
    {track.audioAssetId && <div className="attached-audio"><div className="attached-audio-icon"><AudioLines size={17}/></div><div className="attached-audio-copy"><strong>{track.audioName || 'Audio stem attached'}</strong><span>Imported into this local project · source stem is kept in the project archive</span></div><span className="audio-ready"><span/> Ready</span></div>}
    {isGuitar && <GuitarTabView track={track} song={song} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId} addEvent={addEvent}/>}
    {track.instrumentId === 'drums' && <DrumPadView track={track} addEvent={addEvent} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId}/>}
    {track.instrumentId === 'piano' && <PianoView track={track} song={song} selectedEventId={selectedEventId} setSelectedEventId={setSelectedEventId} addEvent={addEvent}/>}
    {track.instrumentId === 'vocals' && <VocalsPanel track={track} patchTrack={patchTrack}/>}
    {info.type !== 'audio' && <div className="events-section"><div className="section-heading compact"><div><div className="eyebrow">EVENT LIST</div><h3>Notes & articulations <span className="count-pill">{orderedEvents.length}</span></h3></div><div className="event-list-actions"><button className="button button-quiet button-sm" onClick={() => patchTrack(track.id, { events: [] })} disabled={!orderedEvents.length}><Trash2 size={14}/> Clear notes</button><button className="button button-secondary button-sm" onClick={() => addEvent()}><Plus size={14}/> Add event</button></div></div>
      {orderedEvents.length === 0 ? <div className="empty-events"><Music2 size={23}/><div><strong>No notes yet</strong><span>Add notes manually or import a stem and create an analysis draft.</span></div></div> : <div className="event-table-wrap"><table className="event-table"><thead><tr><th>TIME</th><th>{info.type === 'drums' ? 'HIT' : 'PITCH'}</th><th>{isGuitar ? 'STRING / FRET' : 'TYPE'}</th><th>DURATION</th><th>TECHNIQUE</th><th>CONFIDENCE</th><th/></tr></thead><tbody>{orderedEvents.map(event => <tr key={event.id} className={cx(selectedEventId === event.id && 'selected')} onClick={() => setSelectedEventId(event.id)}><td>{fmtTime(beatsToSeconds(event.startBeat, song.bpm))}</td><td><strong>{track.instrumentId === 'drums' ? event.label || 'Hit' : midiName(event.pitchMidi)}</strong></td><td>{isGuitar ? `String ${event.string || 1} · ${getFretForEvent(event, track) ?? '—'}` : event.technique || 'Normal'}</td><td>{event.durationBeats || 0.5} beats</td><td><span className="technique-chip">{(event.technique || 'normal').replace('-', ' ')}</span></td><td>{event.confidence == null ? '—' : `${Math.round(event.confidence * 100)}%`}</td><td><button className="table-play" title="Audition note" onClick={click => { click.stopPropagation(); auditionEvent(track, event); }}><Play size={13}/></button></td></tr>)}</tbody></table></div>}
    </div>}
    {selectedEvent && info.type !== 'audio' && <EventInspector track={track} event={selectedEvent} patchEvent={patchEvent} deleteEvent={deleteSelectedEvent} audition={() => auditionEvent(track, selectedEvent)} song={song}/>}
    <div className="track-bottom-row"><span><span className="tiny-dot"/> Editing {track.name}</span><span>Playhead {fmtTime(playhead)}</span></div>
  </div>;
}

function PedalBoard({ track, patchTrack }) {
  const effects = { gain: 0.72, drive: 0.38, cry: 0, delay: 0.12, delayTime: 0.28, reverb: 0.16, chorus: 0.08, ...(track.effects || {}) };
  const updateEffect = (key, value) => patchTrack(track.id, { effects: { ...effects, [key]: Number(value) } });
  const controls = [
    ['gain', 'Gain', 'Input level', 0, 1, 0.01],
    ['drive', 'Drive', 'Overdrive amount', 0, 1, 0.01],
    ['cry', 'Cry / Wah', 'Wah filter depth', 0, 1, 0.01],
    ['delay', 'Delay', 'Echo mix', 0, 0.85, 0.01],
    ['delayTime', 'Delay time', 'Echo spacing', 0.05, 1.2, 0.01],
    ['reverb', 'Reverb', 'Room / tail', 0, 1, 0.01],
    ['chorus', 'Chorus', 'Modulated width', 0, 1, 0.01]
  ];
  const soundOptions = track.instrumentId === 'bass'
    ? [['bass', 'Bass Amp'], ['clean', 'Clean'], ['overdrive', 'Bass Drive']]
    : track.instrumentId === 'piano'
      ? [['piano', 'Piano'], ['synth', 'Synth Keys'], ['acoustic', 'Soft / Felt']]
      : [['acoustic', 'Acoustic'], ['clean', 'Clean Electric'], ['overdrive', 'Overdrive']];
  return <section className="pedal-board">
    <div className="pedal-board-heading"><div><span className="eyebrow">INSTRUMENT SOUND</span><strong>Sound & pedals</strong></div><label className="sound-select-label">Sound preset<select value={track.sound || soundOptions[0][0]} onChange={event => { const sound = event.target.value; patchTrack(track.id, { sound, effects: { ...effects, drive: sound === 'overdrive' ? Math.max(effects.drive, 0.38) : sound === 'acoustic' || sound === 'clean' ? 0 : effects.drive } }); }}>{soundOptions.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label></div>
    <div className="pedal-row">{controls.map(([key, label, caption, min, max, step]) => <label className="pedal-control" key={key}><span className="pedal-control-top"><strong>{label}</strong><b>{key === 'delayTime' ? `${effects[key].toFixed(2)} s` : `${Math.round(effects[key] * 100)}%`}</b></span><input type="range" min={min} max={max} step={step} value={effects[key]} onChange={event => updateEffect(key, event.target.value)}/><small>{caption}</small></label>)}</div>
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

function GuitarTabView({ track, song, selectedEventId, setSelectedEventId, addEvent }) {
  const tuning = track.tuning || GUITAR_TUNINGS['Standard E'];
  const labels = tuning.map(midiName).reverse();
  const events = track.events || [];
  const lastBeat = Math.max(16, ...events.map(event => (event.startBeat || 0) + (event.durationBeats || 0.5)));
  const bars = Math.max(4, Math.ceil(lastBeat / 4));
  const slotsPerBar = 16;
  const slots = bars * slotsPerBar;
  const eventAt = new Map(events.map(event => [`${event.string || 1}:${Math.round((event.startBeat || 0) * 4)}`, event]));
  const gridWidth = Math.max(760, slots * 18);
  return <div className="tab-card">
    <div className="notation-toolbar"><div><span className="notation-label">GUITAR TAB</span><span className="notation-meta">{track.tuningName || 'Custom tuning'} · {song.timeSignature || '4/4'}</span></div><span className="notation-meta">{bars} bars · 16th-note grid</span></div>
    <div className="tab-grid"><div className="tab-grid-inner" style={{ minWidth: `${gridWidth}px` }}>
      {labels.map((label, index) => {
        const stringNumber = labels.length - index;
        const openMidi = tuning[tuning.length - stringNumber];
        return <div className="tab-row" key={`${track.id}-${stringNumber}`}><span className="string-label">{label.replace(/-?\d+$/, '')}</span><div className="tab-line" style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}>{Array.from({ length: slots }, (_, slot) => {
          const event = eventAt.get(`${stringNumber}:${slot}`);
          const fret = event ? getFretForEvent(event, track) : null;
          return <button key={slot} className={cx('tab-cell', slot % slotsPerBar === 0 && 'bar-cell', event && 'has-note', event?.id === selectedEventId && 'selected')} onClick={() => event ? setSelectedEventId(event.id) : addEvent({ startBeat: slot / 4, durationBeats: 0.25, string: stringNumber, pitchMidi: openMidi })} title={event ? `${midiName(event.pitchMidi)} · ${event.technique || 'normal'} · click to edit` : `Add open-string note at beat ${slot / 4 + 1}`}><span>{event ? tabEventLabel(event, fret) : null}</span></button>;
        })}</div></div>;
      })}
      <div className="tab-beat-label"><span/> <div>{Array.from({ length: bars }, (_, i) => <span key={i}>Bar {i + 1}</span>)}</div></div>
    </div></div>
    <div className="tab-legend"><span><i className="legend-dot note"/> Note</span><span><i className="legend-dot selected"/> Selected event</span><span>Click a fret number to edit it; click an empty slot to add an open-string note.</span></div>
  </div>;
}

function DrumPadView({ track, addEvent, selectedEventId, setSelectedEventId }) {
  const pads = [
    ['Kick', 36, 'kick'], ['Snare', 38, 'snare'], ['Closed Hat', 42, 'hat'], ['Open Hat', 46, 'hat'],
    ['Crash', 49, 'crash'], ['Ride', 51, 'ride'], ['Low Tom', 45, 'tom'], ['Mid Tom', 47, 'tom'],
    ['High Tom', 50, 'tom'], ['Clap', 39, 'snare'], ['Tambourine', 54, 'hat'], ['Cowbell', 56, 'ride']
  ];
  return <div className="drum-card"><div className="notation-toolbar"><div><span className="notation-label">DRUM GRID</span><span className="notation-meta">GM-style percussion map</span></div><span className="notation-meta">Choose a pad to add a hit</span></div><div className="drum-pads">{pads.map(([label, midi, type]) => <button key={midi} className={`drum-pad ${type}`} onClick={() => addEvent({ pitchMidi: midi, label, durationBeats: 0.25, technique: 'normal' })}><span className="drum-pad-symbol">{label === 'Kick' ? 'BD' : label === 'Snare' ? 'SD' : label.includes('Hat') ? 'HH' : label.slice(0, 2).toUpperCase()}</span><strong>{label}</strong><small>MIDI {midi}</small></button>)}</div></div>;
}

function PianoView({ track, song, selectedEventId, setSelectedEventId, addEvent }) {
  const events = track.events || [];
  const totalBeats = Math.max(16, ...events.map(event => (event.startBeat || 0) + (event.durationBeats || 0.5)));
  return <div className="piano-card"><div className="notation-toolbar"><div><span className="notation-label">PIANO ROLL</span><span className="notation-meta">Concert pitch · polyphonic events</span></div><span className="notation-meta">{events.length} notes · {Math.ceil(totalBeats / 4)} bars</span></div><div className="piano-roll">{Array.from({ length: 36 }, (_, row) => {
    const pitch = 84 - row;
    return <div className="piano-roll-row" key={row}><span>{midiName(pitch)}</span><div className="piano-roll-track" onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      const beat = Math.max(0, Math.floor(((event.clientX - bounds.left) / bounds.width) * totalBeats * 4) / 4);
      addEvent({ pitchMidi: pitch, startBeat: beat, durationBeats: 0.5 });
    }}>{events.filter(event => Math.round(event.pitchMidi) === pitch).map(event => <button key={event.id} className={cx('piano-note-block', selectedEventId === event.id && 'selected')} style={{ left: `${Math.min(99, (event.startBeat / totalBeats) * 100)}%`, width: `${Math.max(0.7, (event.durationBeats / totalBeats) * 100)}%` }} onClick={() => setSelectedEventId(event.id)} title={`${midiName(event.pitchMidi)} · ${event.startBeat} beats`}/>)}</div></div>;
  })}</div><div className="piano-roll-footer">Beat 1 <span>Beat {Math.ceil(totalBeats / 2)}</span><span>Beat {Math.ceil(totalBeats)}</span></div><div className="muted-hint">Click an empty pitch row to add a note at that time. Select a note to adjust pitch, timing and velocity.</div></div>;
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
    <div className="settings-card"><h3>Song information</h3><div className="settings-grid"><label>Song title<input value={song.title} onChange={event => patchSong({ title: event.target.value })}/></label><label>Artist / band<input value={song.artist} onChange={event => patchSong({ artist: event.target.value })}/></label><label>Key<input value={song.key || ''} onChange={event => patchSong({ key: event.target.value })}/></label><label>Tempo (BPM)<input type="number" min="30" max="300" value={song.bpm} onChange={event => patchSong({ bpm: Math.max(30, Math.min(300, Number(event.target.value) || 120)) })}/></label><label>Time signature<select value={song.timeSignature} onChange={event => patchSong({ timeSignature: event.target.value })}>{['4/4','3/4','6/8','5/4','7/8','12/8'].map(value => <option key={value}>{value}</option>)}</select></label></div></div>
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
