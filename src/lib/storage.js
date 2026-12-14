import { openDB } from 'idb';
import JSZip from 'jszip';
import { createId } from './music';

const DB_NAME = 'mi-chords-workspace';
const DB_VERSION = 1;
let databasePromise;

function database() {
  if (!databasePromise) {
    databasePromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
      }
    });
  }
  return databasePromise;
}

export async function listSongs() {
  const db = await database();
  const songs = await db.getAll('songs');
  return songs.sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));
}

export async function saveSong(song) {
  const db = await database();
  const updated = { ...song, updatedAt: new Date().toISOString() };
  await db.put('songs', updated);
  return updated;
}

export async function deleteSong(id) {
  const db = await database();
  const song = await db.get('songs', id);
  const tx = db.transaction(['songs', 'assets'], 'readwrite');
  const assetDeletes = (song?.tracks || []).filter(track => track.audioAssetId).map(track => tx.objectStore('assets').delete(track.audioAssetId));
  await Promise.all(assetDeletes);
  await tx.objectStore('songs').delete(id);
  await tx.done;
}

export async function saveAsset(file, name = file.name) {
  const db = await database();
  const asset = { id: createId('asset'), name, type: file.type || 'application/octet-stream', blob: file, size: file.size };
  await db.put('assets', asset);
  return asset;
}

export async function getAsset(id) {
  if (!id) return null;
  const db = await database();
  return (await db.get('assets', id)) || null;
}

export async function removeAsset(id) {
  if (!id) return;
  const db = await database();
  await db.delete('assets', id);
}

export async function exportSong(song) {
  const zip = new JSZip();
  const manifest = { format: 'michords', version: 1, exportedAt: new Date().toISOString(), song, assets: [] };
  for (const track of song.tracks || []) {
    if (!track.audioAssetId) continue;
    const asset = await getAsset(track.audioAssetId);
    if (!asset?.blob) continue;
    const extension = (asset.name.split('.').pop() || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    const path = `assets/${track.id}.${extension}`;
    zip.file(path, asset.blob);
    manifest.assets.push({ trackId: track.id, path, name: asset.name, type: asset.type, size: asset.size });
  }
  zip.file('project.json', JSON.stringify(manifest, null, 2));
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

export async function importSongArchive(file) {
  const zip = await JSZip.loadAsync(file);
  const projectFile = zip.file('project.json');
  if (!projectFile) throw new Error('Project archive is missing project.json.');
  const manifest = JSON.parse(await projectFile.async('string'));
  if (manifest.format !== 'michords' || !manifest.song || !Array.isArray(manifest.song.tracks)) {
    throw new Error('This is not a supported Mi-Chords project archive.');
  }
  const song = structuredClone(manifest.song);
  song.id = createId('song');
  song.title = `${song.title || 'Imported Song'} (imported)`;
  song.createdAt = new Date().toISOString();
  song.updatedAt = new Date().toISOString();
  const assetRecords = manifest.assets || [];
  for (const item of assetRecords) {
    const entry = zip.file(item.path);
    if (!entry) continue;
    const blob = await entry.async('blob');
    const asset = await saveAsset(new File([blob], item.name || 'track-audio', { type: item.type || blob.type }));
    const track = song.tracks.find(row => row.id === item.trackId);
    if (track) track.audioAssetId = asset.id;
  }
  await saveSong(song);
  return song;
}

export async function saveImportedAudioToTrack(file, song, trackId) {
  const previous = song.tracks.find(track => track.id === trackId)?.audioAssetId;
  const asset = await saveAsset(file);
  if (previous) { const db = await database(); await db.delete('assets', previous); }
  const tracks = song.tracks.map(track => track.id === trackId ? {
    ...track, audioAssetId: asset.id, audioName: file.name, audioType: file.type, audioSize: file.size
  } : track);
  return saveSong({ ...song, tracks });
}

export async function buildStaticLibrary() {
  const response = await fetch(`${import.meta.env.BASE_URL}library/manifest.json`);
  if (!response.ok) return [];
  const manifest = await response.json();
  return Array.isArray(manifest.projects) ? manifest.projects : [];
}
