import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ROOM_BACKGROUND,
  ROOM_BACKGROUND_PRESETS,
  STUDIO_LIBRARY,
  type ChatMessageItem,
  type MusicTrack,
  type PlaybackControlMode,
  type RoomFullState,
  type RoomMemberOnline,
  type RoomSummary,
  type TrackItem,
  type UserPublic,
} from '../src/shared/types.ts';
import { hashPassword } from './auth.ts';

const defaultDbPath =
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    ? '/tmp/tuneroom.db'
    : './data/tuneroom.db';
const dbPath = path.resolve(process.cwd(), process.env.DB_PATH || defaultDbPath);
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    avatar_color TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    is_guest INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    background_url TEXT NOT NULL DEFAULT '/src/assets/images/hero_tuneroom_stage_1795436346925.jpg',
    host_id TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 1,
    is_locked INTEGER NOT NULL DEFAULT 0,
    chat_muted INTEGER NOT NULL DEFAULT 0,
    allow_guest_queue INTEGER NOT NULL DEFAULT 1,
    playback_mode TEXT NOT NULL DEFAULT 'everyone',
    current_track_id TEXT,
    is_playing INTEGER NOT NULL DEFAULT 0,
    playback_position_sec REAL NOT NULL DEFAULT 0,
    playback_updated_at_ms INTEGER NOT NULL,
    playback_seq INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS room_members (
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    is_banned INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, user_id),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    duration_sec REAL NOT NULL,
    audio_url TEXT NOT NULL,
    cover_url TEXT NOT NULL,
    added_by_id TEXT NOT NULL,
    added_by_name TEXT NOT NULL,
    position INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS votes (
    track_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    value INTEGER NOT NULL,
    PRIMARY KEY (track_id, user_id),
    FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    avatar_color TEXT NOT NULL,
    content TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'chat',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS saved_tracks (
    user_id TEXT NOT NULL,
    track_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    album TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'English',
    genre TEXT NOT NULL DEFAULT 'Music',
    duration_sec INTEGER NOT NULL DEFAULT 30,
    audio_url TEXT NOT NULL,
    cover_url TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'itunes',
    saved_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, track_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_tracks_room_status ON tracks(room_id, status, position);
  CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages(room_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_saved_tracks_user_saved ON saved_tracks(user_id, saved_at DESC);
`);

// Safe migration for existing databases without background_url or repeat_track
try {
  db.exec(
    `ALTER TABLE rooms ADD COLUMN background_url TEXT NOT NULL DEFAULT '${DEFAULT_ROOM_BACKGROUND}';`
  );
} catch {
  // Column already exists
}
try {
  db.exec('ALTER TABLE rooms ADD COLUMN repeat_track INTEGER NOT NULL DEFAULT 0;');
} catch {
  // Column already exists
}

export const AVATAR_COLORS = [
  '#F59E0B',
  '#10B981',
  '#3B82F6',
  '#EC4899',
  '#8B5CF6',
  '#06B6D4',
  '#F97316',
];

export interface UserRow {
  id: string;
  username: string;
  email: string;
  display_name: string;
  password_hash: string;
  avatar_color: string;
  bio: string;
  is_guest: number;
  created_at: number;
}

export interface RoomRow {
  id: string;
  code: string;
  name: string;
  description: string;
  background_url: string;
  host_id: string;
  is_public: number;
  is_locked: number;
  chat_muted: number;
  allow_guest_queue: number;
  playback_mode: string;
  repeat_track: number;
  current_track_id: string | null;
  is_playing: number;
  playback_position_sec: number;
  playback_updated_at_ms: number;
  playback_seq: number;
  created_at: number;
}

export function toUserPublic(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    avatarColor: row.avatar_color,
    bio: row.bio,
    isGuest: row.is_guest === 1,
    createdAt: row.created_at,
  };
}

export function getUserById(id: string): UserRow | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  return row ?? null;
}

export function getUserByEmailOrUsername(identifier: string): UserRow | null {
  const norm = identifier.trim().toLowerCase();
  const row = db
    .prepare('SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ?')
    .get(norm, norm) as UserRow | undefined;
  return row ?? null;
}

export function createUser(input: {
  username: string;
  email: string;
  displayName: string;
  passwordHash: string;
  avatarColor?: string;
  bio?: string;
  isGuest?: boolean;
}): UserRow {
  const id = `usr_${crypto.randomUUID()}`;
  const now = Date.now();
  const avatarColor =
    input.avatarColor || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  db.prepare(
    `INSERT INTO users (id, username, email, display_name, password_hash, avatar_color, bio, is_guest, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.username.trim(),
    input.email.trim().toLowerCase(),
    input.displayName.trim(),
    input.passwordHash,
    avatarColor,
    input.bio?.trim() ?? '',
    input.isGuest ? 1 : 0,
    now
  );
  return getUserById(id)!;
}

export function updateUserProfile(
  userId: string,
  updates: { displayName?: string; bio?: string; avatarColor?: string }
): UserRow | null {
  const existing = getUserById(userId);
  if (!existing) return null;
  const displayName = updates.displayName?.trim() || existing.display_name;
  const bio = updates.bio !== undefined ? updates.bio.trim() : existing.bio;
  const avatarColor = updates.avatarColor || existing.avatar_color;
  db.prepare('UPDATE users SET display_name = ?, bio = ?, avatar_color = ? WHERE id = ?').run(
    displayName,
    bio,
    avatarColor,
    userId
  );
  return getUserById(userId);
}

export function upgradeGuestUser(
  userId: string,
  input: { username: string; email: string; displayName: string; passwordHash: string }
): UserRow | null {
  db.prepare(
    `UPDATE users
     SET username = ?, email = ?, display_name = ?, password_hash = ?, is_guest = 0
     WHERE id = ?`
  ).run(
    input.username.trim(),
    input.email.trim().toLowerCase(),
    input.displayName.trim(),
    input.passwordHash,
    userId
  );
  return getUserById(userId);
}

export function generateUniqueRoomCode(): string {
  for (let i = 0; i < 20; i++) {
    const num = Math.floor(1000 + Math.random() * 9000);
    const code = `TR-${num}`;
    const existing = db.prepare('SELECT id FROM rooms WHERE code = ?').get(code);
    if (!existing) return code;
  }
  return `TR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function getRoomByCode(code: string): RoomRow | null {
  const normalized = code.trim().toUpperCase();
  const row = db.prepare('SELECT * FROM rooms WHERE upper(code) = ?').get(normalized) as
    | RoomRow
    | undefined;
  return row ?? null;
}

export function getRoomById(id: string): RoomRow | null {
  const row = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as RoomRow | undefined;
  return row ?? null;
}

export function createRoom(input: {
  name: string;
  description: string;
  backgroundUrl?: string;
  hostId: string;
  isPublic: boolean;
  playbackMode: PlaybackControlMode;
  allowGuestQueue: boolean;
  starterSlugs?: string[];
  preferredCode?: string;
}): RoomRow {
  const id = `rm_${crypto.randomUUID()}`;
  const code = input.preferredCode ? input.preferredCode.toUpperCase() : generateUniqueRoomCode();
  const now = Date.now();
  const host = getUserById(input.hostId)!;
  const bgUrl = input.backgroundUrl?.trim() || DEFAULT_ROOM_BACKGROUND;

  db.prepare(
    `INSERT INTO rooms (
      id, code, name, description, background_url, host_id, is_public, is_locked, chat_muted,
      allow_guest_queue, playback_mode, current_track_id, is_playing,
      playback_position_sec, playback_updated_at_ms, playback_seq, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, 0, 0, ?, 1, ?)`
  ).run(
    id,
    code,
    input.name.trim(),
    input.description.trim(),
    bgUrl,
    input.hostId,
    input.isPublic ? 1 : 0,
    input.allowGuestQueue ? 1 : 0,
    input.playbackMode,
    now,
    now
  );

  db.prepare(
    'INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at, is_banned) VALUES (?, ?, ?, 0)'
  ).run(id, input.hostId, now);

  const slugs = input.starterSlugs ?? [];
  let firstTrackId: string | null = null;
  slugs.forEach((slug, idx) => {
    const template = STUDIO_LIBRARY.find((t) => t.slug === slug);
    if (!template) return;
    const trackId = `trk_${crypto.randomUUID()}`;
    const isFirst = idx === 0;
    if (isFirst) firstTrackId = trackId;
    db.prepare(
      `INSERT INTO tracks (
        id, room_id, title, artist, duration_sec, audio_url, cover_url,
        added_by_id, added_by_name, position, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      trackId,
      id,
      template.title,
      template.artist,
      template.durationSec,
      template.audioUrl,
      template.coverUrl,
      host.id,
      host.display_name,
      idx,
      isFirst ? 'playing' : 'queued',
      now + idx
    );
  });

  if (firstTrackId) {
    db.prepare('UPDATE rooms SET current_track_id = ?, is_playing = 1 WHERE id = ?').run(
      firstTrackId,
      id
    );
  }

  insertMessage({
    roomId: id,
    userId: host.id,
    username: host.username,
    displayName: host.display_name,
    avatarColor: host.avatar_color,
    content: `${host.display_name} created the room ${code}.`,
    kind: 'system',
  });

  return getRoomById(id)!;
}

export function updateRoomSettings(
  roomId: string,
  updates: {
    name?: string;
    description?: string;
    backgroundUrl?: string;
    isPublic?: boolean;
    isLocked?: boolean;
    chatMuted?: boolean;
    allowGuestQueue?: boolean;
    playbackMode?: PlaybackControlMode;
  }
): RoomRow | null {
  const existing = getRoomById(roomId);
  if (!existing) return null;
  db.prepare(
    `UPDATE rooms
     SET name = ?, description = ?, background_url = ?, is_public = ?, is_locked = ?,
         chat_muted = ?, allow_guest_queue = ?, playback_mode = ?
     WHERE id = ?`
  ).run(
    updates.name !== undefined ? updates.name.trim() : existing.name,
    updates.description !== undefined ? updates.description.trim() : existing.description,
    updates.backgroundUrl !== undefined
      ? updates.backgroundUrl.trim()
      : existing.background_url || DEFAULT_ROOM_BACKGROUND,
    updates.isPublic !== undefined ? (updates.isPublic ? 1 : 0) : existing.is_public,
    updates.isLocked !== undefined ? (updates.isLocked ? 1 : 0) : existing.is_locked,
    updates.chatMuted !== undefined ? (updates.chatMuted ? 1 : 0) : existing.chat_muted,
    updates.allowGuestQueue !== undefined
      ? updates.allowGuestQueue
        ? 1
        : 0
      : existing.allow_guest_queue,
    updates.playbackMode !== undefined ? updates.playbackMode : existing.playback_mode,
    roomId
  );
  return getRoomById(roomId);
}

export function deleteRoomById(roomId: string): void {
  db.prepare('DELETE FROM rooms WHERE id = ?').run(roomId);
}

export function setRoomHost(roomId: string, newHostId: string): void {
  db.prepare('UPDATE rooms SET host_id = ? WHERE id = ?').run(newHostId, roomId);
}

export function setRoomRepeatTrack(roomId: string, repeatTrack: boolean): RoomRow | null {
  db.prepare('UPDATE rooms SET repeat_track = ? WHERE id = ?').run(repeatTrack ? 1 : 0, roomId);
  return getRoomById(roomId);
}

export function getSavedTracksForUser(userId: string): MusicTrack[] {
  const rows = db
    .prepare('SELECT * FROM saved_tracks WHERE user_id = ? ORDER BY saved_at DESC')
    .all(userId) as Array<{
    track_id: string;
    title: string;
    artist: string;
    album: string;
    language: MusicTrack['language'];
    genre: string;
    duration_sec: number;
    audio_url: string;
    cover_url: string;
    source: 'itunes' | 'studio';
  }>;

  return rows.map((r) => ({
    id: r.track_id,
    title: r.title,
    artist: r.artist,
    album: r.album,
    language: r.language,
    genre: r.genre,
    durationSec: r.duration_sec,
    audioUrl: r.audio_url,
    coverUrl: r.cover_url,
    source: r.source === 'studio' ? 'studio' : 'itunes',
  }));
}

export function saveTrackForUser(userId: string, track: MusicTrack): MusicTrack {
  const now = Date.now();
  db.prepare(
    `INSERT INTO saved_tracks (
      user_id, track_id, title, artist, album, language, genre,
      duration_sec, audio_url, cover_url, source, saved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, track_id) DO UPDATE SET saved_at = excluded.saved_at`
  ).run(
    userId,
    track.id,
    track.title,
    track.artist,
    track.album,
    track.language,
    track.genre,
    track.durationSec,
    track.audioUrl,
    track.coverUrl,
    track.source,
    now
  );
  return track;
}

export function removeSavedTrackForUser(userId: string, trackId: string): void {
  db.prepare('DELETE FROM saved_tracks WHERE user_id = ? AND track_id = ?').run(userId, trackId);
}

export function recordRoomMember(roomId: string, userId: string): { banned: boolean } {
  const existing = db
    .prepare('SELECT is_banned FROM room_members WHERE room_id = ? AND user_id = ?')
    .get(roomId, userId) as { is_banned: number } | undefined;
  if (existing && existing.is_banned === 1) {
    return { banned: true };
  }
  if (!existing) {
    db.prepare(
      'INSERT INTO room_members (room_id, user_id, joined_at, is_banned) VALUES (?, ?, ?, 0)'
    ).run(roomId, userId, Date.now());
  }
  return { banned: false };
}

export function banRoomMember(roomId: string, userId: string): void {
  db.prepare(
    `INSERT INTO room_members (room_id, user_id, joined_at, is_banned)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(room_id, user_id) DO UPDATE SET is_banned = 1`
  ).run(roomId, userId, Date.now());
}

export function getRoomTracks(roomId: string, viewerUserId?: string): TrackItem[] {
  const rows = db
    .prepare(
      `SELECT t.*,
        COALESCE(SUM(CASE WHEN v.value = 1 THEN 1 ELSE 0 END), 0) AS upvotes,
        COALESCE(SUM(CASE WHEN v.value = -1 THEN 1 ELSE 0 END), 0) AS downvotes,
        COALESCE(SUM(v.value), 0) AS score
       FROM tracks t
       LEFT JOIN votes v ON v.track_id = t.id
       WHERE t.room_id = ? AND t.status IN ('playing', 'queued')
       GROUP BY t.id
       ORDER BY CASE WHEN t.status = 'playing' THEN 0 ELSE 1 END, t.position ASC, t.created_at ASC`
    )
    .all(roomId) as Array<{
    id: string;
    room_id: string;
    title: string;
    artist: string;
    duration_sec: number;
    audio_url: string;
    cover_url: string;
    added_by_id: string;
    added_by_name: string;
    position: number;
    status: 'queued' | 'playing' | 'played' | 'failed';
    upvotes: number;
    downvotes: number;
    score: number;
    created_at: number;
  }>;

  const myVotes = new Map<string, 1 | -1>();
  if (viewerUserId) {
    const vRows = db
      .prepare(
        `SELECT v.track_id, v.value FROM votes v
         JOIN tracks t ON t.id = v.track_id
         WHERE t.room_id = ? AND v.user_id = ?`
      )
      .all(roomId, viewerUserId) as Array<{ track_id: string; value: number }>;
    for (const vr of vRows) {
      if (vr.value === 1 || vr.value === -1) {
        myVotes.set(vr.track_id, vr.value);
      }
    }
  }

  return rows.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    title: r.title,
    artist: r.artist,
    durationSec: r.duration_sec,
    audioUrl: r.audio_url,
    coverUrl: r.cover_url,
    addedById: r.added_by_id,
    addedByName: r.added_by_name,
    position: r.position,
    status: r.status,
    upvotes: Number(r.upvotes || 0),
    downvotes: Number(r.downvotes || 0),
    score: Number(r.score || 0),
    myVote: myVotes.get(r.id) ?? 0,
    createdAt: r.created_at,
  }));
}

export function addTrackToRoom(input: {
  roomId: string;
  title: string;
  artist: string;
  durationSec: number;
  audioUrl: string;
  coverUrl: string;
  addedById: string;
  addedByName: string;
}): { track: TrackItem; startedPlaying: boolean } {
  const room = getRoomById(input.roomId)!;
  const maxPosRow = db
    .prepare(
      "SELECT COALESCE(MAX(position), -1) AS maxPos FROM tracks WHERE room_id = ? AND status = 'queued'"
    )
    .get(input.roomId) as { maxPos: number };

  const id = `trk_${crypto.randomUUID()}`;
  const now = Date.now();
  const shouldStartNow = !room.current_track_id;
  const status = shouldStartNow ? 'playing' : 'queued';
  const position = shouldStartNow ? 0 : Number(maxPosRow.maxPos) + 1;

  db.prepare(
    `INSERT INTO tracks (
      id, room_id, title, artist, duration_sec, audio_url, cover_url,
      added_by_id, added_by_name, position, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.roomId,
    input.title.trim(),
    input.artist.trim(),
    input.durationSec,
    input.audioUrl.trim(),
    input.coverUrl.trim(),
    input.addedById,
    input.addedByName,
    position,
    status,
    now
  );

  if (shouldStartNow) {
    db.prepare(
      `UPDATE rooms
       SET current_track_id = ?, is_playing = 1, playback_position_sec = 0,
           playback_updated_at_ms = ?, playback_seq = playback_seq + 1
       WHERE id = ?`
    ).run(id, now, input.roomId);
  }

  const tracks = getRoomTracks(input.roomId, input.addedById);
  const track = tracks.find((t) => t.id === id)!;
  return { track, startedPlaying: shouldStartNow };
}

export function voteOnTrack(
  roomId: string,
  trackId: string,
  userId: string,
  value: 1 | -1
): void {
  const track = db
    .prepare("SELECT id, status FROM tracks WHERE id = ? AND room_id = ? AND status = 'queued'")
    .get(trackId, roomId) as { id: string; status: string } | undefined;
  if (!track) return;

  const existing = db
    .prepare('SELECT value FROM votes WHERE track_id = ? AND user_id = ?')
    .get(trackId, userId) as { value: number } | undefined;

  if (existing && existing.value === value) {
    db.prepare('DELETE FROM votes WHERE track_id = ? AND user_id = ?').run(trackId, userId);
  } else {
    db.prepare(
      `INSERT INTO votes (track_id, user_id, value) VALUES (?, ?, ?)
       ON CONFLICT(track_id, user_id) DO UPDATE SET value = excluded.value`
    ).run(trackId, userId, value);
  }

  // Re-order queued tracks by score DESC, position ASC
  const queued = db
    .prepare(
      `SELECT t.id, COALESCE(SUM(v.value), 0) AS score
       FROM tracks t
       LEFT JOIN votes v ON v.track_id = t.id
       WHERE t.room_id = ? AND t.status = 'queued'
       GROUP BY t.id
       ORDER BY score DESC, t.position ASC, t.created_at ASC`
    )
    .all(roomId) as Array<{ id: string; score: number }>;

  const updateStmt = db.prepare('UPDATE tracks SET position = ? WHERE id = ?');
  queued.forEach((item, idx) => {
    updateStmt.run(idx, item.id);
  });
}

export function reorderQueuedTrack(
  roomId: string,
  trackId: string,
  direction: 'up' | 'down'
): boolean {
  const queued = db
    .prepare(
      "SELECT id, position FROM tracks WHERE room_id = ? AND status = 'queued' ORDER BY position ASC, created_at ASC"
    )
    .all(roomId) as Array<{ id: string; position: number }>;

  const idx = queued.findIndex((t) => t.id === trackId);
  if (idx === -1) return false;
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= queued.length) return false;

  const swapped = [...queued];
  const temp = swapped[idx];
  swapped[idx] = swapped[targetIdx];
  swapped[targetIdx] = temp;

  const updateStmt = db.prepare('UPDATE tracks SET position = ? WHERE id = ?');
  swapped.forEach((item, index) => {
    updateStmt.run(index, item.id);
  });
  return true;
}

export function removeTrackFromRoom(roomId: string, trackId: string): TrackItem | null {
  const tracks = getRoomTracks(roomId);
  const target = tracks.find((t) => t.id === trackId);
  if (!target) return null;
  if (target.status === 'playing') {
    return null;
  }
  db.prepare('DELETE FROM tracks WHERE id = ? AND room_id = ?').run(trackId, roomId);
  const remaining = db
    .prepare(
      "SELECT id FROM tracks WHERE room_id = ? AND status = 'queued' ORDER BY position ASC, created_at ASC"
    )
    .all(roomId) as Array<{ id: string }>;
  const updateStmt = db.prepare('UPDATE tracks SET position = ? WHERE id = ?');
  remaining.forEach((item, idx) => updateStmt.run(idx, item.id));
  return target;
}

export function advanceRoomTrack(
  roomId: string,
  markCurrentAs: 'played' | 'failed' = 'played'
): { previousTrackId: string | null; nextTrackId: string | null } {
  const room = getRoomById(roomId);
  if (!room) return { previousTrackId: null, nextTrackId: null };

  const previousTrackId = room.current_track_id;
  if (previousTrackId) {
    db.prepare('UPDATE tracks SET status = ? WHERE id = ?').run(markCurrentAs, previousTrackId);
  }

  const next = db
    .prepare(
      "SELECT id FROM tracks WHERE room_id = ? AND status = 'queued' ORDER BY position ASC, created_at ASC LIMIT 1"
    )
    .get(roomId) as { id: string } | undefined;

  const now = Date.now();
  if (next) {
    db.prepare("UPDATE tracks SET status = 'playing' WHERE id = ?").run(next.id);
    db.prepare(
      `UPDATE rooms
       SET current_track_id = ?, is_playing = 1, playback_position_sec = 0,
           playback_updated_at_ms = ?, playback_seq = playback_seq + 1
       WHERE id = ?`
    ).run(next.id, now, roomId);
    return { previousTrackId, nextTrackId: next.id };
  }

  db.prepare(
    `UPDATE rooms
     SET current_track_id = NULL, is_playing = 0, playback_position_sec = 0,
         playback_updated_at_ms = ?, playback_seq = playback_seq + 1
     WHERE id = ?`
  ).run(now, roomId);

  return { previousTrackId, nextTrackId: null };
}

export function setRoomPlaybackState(
  roomId: string,
  updates: { isPlaying: boolean; positionSec: number }
): RoomRow | null {
  const now = Date.now();
  db.prepare(
    `UPDATE rooms
     SET is_playing = ?, playback_position_sec = ?, playback_updated_at_ms = ?,
         playback_seq = playback_seq + 1
     WHERE id = ?`
  ).run(updates.isPlaying ? 1 : 0, Math.max(0, updates.positionSec), now, roomId);
  return getRoomById(roomId);
}

export function insertMessage(input: {
  roomId: string;
  userId: string;
  username: string;
  displayName: string;
  avatarColor: string;
  content: string;
  kind: 'chat' | 'system';
}): ChatMessageItem {
  const id = `msg_${crypto.randomUUID()}`;
  const now = Date.now();
  db.prepare(
    `INSERT INTO messages (id, room_id, user_id, username, display_name, avatar_color, content, kind, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.roomId,
    input.userId,
    input.username,
    input.displayName,
    input.avatarColor,
    input.content.trim(),
    input.kind,
    now
  );
  return {
    id,
    roomId: input.roomId,
    userId: input.userId,
    username: input.username,
    displayName: input.displayName,
    avatarColor: input.avatarColor,
    content: input.content.trim(),
    kind: input.kind,
    createdAt: now,
  };
}

export function getRoomMessages(roomId: string, limit = 80): ChatMessageItem[] {
  const rows = db
    .prepare(
      'SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(roomId, limit) as Array<{
    id: string;
    room_id: string;
    user_id: string;
    username: string;
    display_name: string;
    avatar_color: string;
    content: string;
    kind: 'chat' | 'system';
    created_at: number;
  }>;

  return rows.reverse().map((r) => ({
    id: r.id,
    roomId: r.room_id,
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name,
    avatarColor: r.avatar_color,
    content: r.content,
    kind: r.kind,
    createdAt: r.created_at,
  }));
}

export function buildRoomSummary(room: RoomRow, onlineCount: number): RoomSummary {
  const host = getUserById(room.host_id);
  const currentTrack = room.current_track_id
    ? (db.prepare('SELECT title, artist, cover_url FROM tracks WHERE id = ?').get(room.current_track_id) as
        | { title: string; artist: string; cover_url: string }
        | undefined)
    : undefined;
  const qCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM tracks WHERE room_id = ? AND status = 'queued'")
    .get(room.id) as { cnt: number };

  return {
    id: room.id,
    code: room.code,
    name: room.name,
    description: room.description,
    backgroundUrl: room.background_url || DEFAULT_ROOM_BACKGROUND,
    hostId: room.host_id,
    hostName: host?.display_name ?? 'Unknown Host',
    isPublic: room.is_public === 1,
    isLocked: room.is_locked === 1,
    chatMuted: room.chat_muted === 1,
    allowGuestQueue: room.allow_guest_queue === 1,
    playbackMode: (room.playback_mode === 'host' ? 'host' : 'everyone') as PlaybackControlMode,
    repeatTrack: room.repeat_track === 1,
    onlineCount,
    queueCount: Number(qCount.cnt || 0),
    currentTrackTitle: currentTrack?.title ?? null,
    currentTrackArtist: currentTrack?.artist ?? null,
    currentTrackCover: currentTrack?.cover_url ?? null,
    isPlaying: room.is_playing === 1,
    createdAt: room.created_at,
  };
}

export function listPublicRooms(onlineCountFn: (roomId: string) => number): RoomSummary[] {
  const rows = db
    .prepare('SELECT * FROM rooms WHERE is_public = 1 ORDER BY created_at DESC')
    .all() as unknown as RoomRow[];
  return rows.map((r) => buildRoomSummary(r, onlineCountFn(r.id)));
}

export function listUserRooms(userId: string, onlineCountFn: (roomId: string) => number): RoomSummary[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT r.*
       FROM rooms r
       LEFT JOIN room_members m ON m.room_id = r.id
       WHERE r.host_id = ? OR (m.user_id = ? AND m.is_banned = 0)
       ORDER BY r.created_at DESC`
    )
    .all(userId, userId) as unknown as RoomRow[];
  return rows.map((r) => buildRoomSummary(r, onlineCountFn(r.id)));
}

export function buildRoomFullState(
  room: RoomRow,
  members: RoomMemberOnline[],
  viewerUserId?: string
): RoomFullState {
  const host = getUserById(room.host_id);
  const allTracks = getRoomTracks(room.id, viewerUserId);
  const currentTrack = allTracks.find((t) => t.id === room.current_track_id) ?? null;
  const queue = allTracks.filter((t) => t.status === 'queued');

  return {
    room: {
      id: room.id,
      code: room.code,
      name: room.name,
      description: room.description,
      backgroundUrl: room.background_url || DEFAULT_ROOM_BACKGROUND,
      hostId: room.host_id,
      hostName: host?.display_name ?? 'Unknown Host',
      isPublic: room.is_public === 1,
      isLocked: room.is_locked === 1,
      chatMuted: room.chat_muted === 1,
      allowGuestQueue: room.allow_guest_queue === 1,
      playbackMode: (room.playback_mode === 'host' ? 'host' : 'everyone') as PlaybackControlMode,
      repeatTrack: room.repeat_track === 1,
      createdAt: room.created_at,
    },
    playback: {
      currentTrackId: room.current_track_id,
      isPlaying: room.is_playing === 1,
      positionSec: room.playback_position_sec,
      updatedAtMs: room.playback_updated_at_ms,
      seq: room.playback_seq,
    },
    currentTrack,
    queue,
    members,
    messages: getRoomMessages(room.id, 80),
    serverNowMs: Date.now(),
  };
}

export function seedInitialData(): void {
  const userCount = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
  if (userCount > 0) {
    // Ensure existing seeded rooms have distinct background images rather than sharing one migration default
    db.prepare(
      "UPDATE rooms SET background_url = ? WHERE code = 'TR-2048' AND background_url = '/src/assets/images/hero_tuneroom_stage_1795436346925.jpg'"
    ).run(ROOM_BACKGROUND_PRESETS[0].url);
    db.prepare(
      "UPDATE rooms SET background_url = ? WHERE code = 'TR-5190' AND background_url = '/src/assets/images/hero_tuneroom_stage_1795436346925.jpg'"
    ).run(ROOM_BACKGROUND_PRESETS[1].url);
    db.prepare(
      "UPDATE rooms SET background_url = ? WHERE code = 'TR-7731' AND background_url = '/src/assets/images/hero_tuneroom_stage_1795436346925.jpg'"
    ).run(ROOM_BACKGROUND_PRESETS[3].url);
    db.prepare(
      "UPDATE tracks SET cover_url = '/src/assets/images/golden_pulse_beat_1795437544483.jpg' WHERE audio_url = '/api/audio/sample/golden-pulse'"
    ).run();
    db.prepare(
      "UPDATE tracks SET cover_url = '/src/assets/images/coastal_acoustic_session_1795437543830.jpg' WHERE audio_url = '/api/audio/sample/coastal-echo'"
    ).run();
    return;
  }

  const alex = createUser({
    username: 'alexmercer',
    email: 'alex@tuneroom.app',
    displayName: 'Alex Mercer',
    passwordHash: hashPassword('TuneRoomDemo1!'),
    avatarColor: '#F59E0B',
    bio: 'Vinyl archivist & late-night ambient curator.',
  });

  const maya = createUser({
    username: 'mayalin',
    email: 'maya@tuneroom.app',
    displayName: 'Maya Lin',
    passwordHash: hashPassword('TuneRoomDemo2!'),
    avatarColor: '#10B981',
    bio: 'Sound designer hosting deep focus sessions.',
  });

  const sam = createUser({
    username: 'samrivera',
    email: 'sam@tuneroom.app',
    displayName: 'Sam Rivera',
    passwordHash: hashPassword('TuneRoomDemo3!'),
    avatarColor: '#3B82F6',
    bio: 'Jazz enthusiast and weekend crate digger.',
  });

  const room1 = createRoom({
    name: 'Late Night Analog',
    description: 'Warm Rhodes chords, tape hiss, and slow nocturnal grooves.',
    backgroundUrl: ROOM_BACKGROUND_PRESETS[0].url,
    hostId: alex.id,
    isPublic: true,
    playbackMode: 'everyone',
    allowGuestQueue: true,
    starterSlugs: ['midnight-vinyl', 'velvet-session', 'golden-pulse'],
    preferredCode: 'TR-2048',
  });

  const room2 = createRoom({
    name: 'Nordic Ambient & Study',
    description: 'Uninterrupted atmospheric pads and acoustic textures for deep work.',
    backgroundUrl: ROOM_BACKGROUND_PRESETS[1].url,
    hostId: maya.id,
    isPublic: true,
    playbackMode: 'everyone',
    allowGuestQueue: true,
    starterSlugs: ['analog-horizon', 'coastal-echo', 'neon-drift'],
    preferredCode: 'TR-5190',
  });

  const room3 = createRoom({
    name: 'Velvet Jazz Session',
    description: 'Afternoon acoustic jazz trios and warm upright bass lines.',
    backgroundUrl: ROOM_BACKGROUND_PRESETS[3].url,
    hostId: alex.id,
    isPublic: true,
    playbackMode: 'host',
    allowGuestQueue: true,
    starterSlugs: ['velvet-session', 'coastal-echo'],
    preferredCode: 'TR-7731',
  });

  recordRoomMember(room1.id, sam.id);
  recordRoomMember(room2.id, alex.id);

  insertMessage({
    roomId: room1.id,
    userId: alex.id,
    username: alex.username,
    displayName: alex.display_name,
    avatarColor: alex.avatar_color,
    content: 'Welcome to Late Night Analog — add your favorite tracks to the queue.',
    kind: 'chat',
  });
  insertMessage({
    roomId: room1.id,
    userId: sam.id,
    username: sam.username,
    displayName: sam.display_name,
    avatarColor: sam.avatar_color,
    content: 'That Rhodes intro sounds crisp in sync!',
    kind: 'chat',
  });
  insertMessage({
    roomId: room2.id,
    userId: maya.id,
    username: maya.username,
    displayName: maya.display_name,
    avatarColor: maya.avatar_color,
    content: 'Focus block starting now. Feel free to queue ambient cuts.',
    kind: 'chat',
  });
  insertMessage({
    roomId: room3.id,
    userId: alex.id,
    username: alex.username,
    displayName: alex.display_name,
    avatarColor: alex.avatar_color,
    content: 'Host-controlled playback active here — queue and vote away!',
    kind: 'chat',
  });
}
