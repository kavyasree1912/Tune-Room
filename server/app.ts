import crypto from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import {
  DEFAULT_ROOM_BACKGROUND,
  MUSIC_LANGUAGES,
  STUDIO_LIBRARY,
  type MusicTrack,
  type PlaybackControlMode,
} from '../src/shared/types.ts';
import { serveSampleAudio } from './audio.ts';
import {
  clearSessionCookie,
  hashPassword,
  optionalAuth,
  requireAuth,
  setSessionCookie,
  signAuthToken,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  addTrackToRoom,
  advanceRoomTrack,
  buildRoomFullState,
  createRoom,
  createUser,
  deleteRoomById,
  getRoomByCode,
  getRoomById,
  getRoomMessages,
  getRoomTracks,
  getSavedTracksForUser,
  getUserByEmailOrUsername,
  getUserById,
  insertMessage,
  listPublicRooms,
  listUserRooms,
  recordRoomMember,
  removeSavedTrackForUser,
  removeTrackFromRoom,
  reorderQueuedTrack,
  saveTrackForUser,
  seedInitialData,
  setRoomHost,
  setRoomPlaybackState,
  setRoomRepeatTrack,
  toUserPublic,
  updateRoomSettings,
  updateUserProfile,
  upgradeGuestUser,
  voteOnTrack,
} from './db.ts';
import { sanitizeMusicLanguage, searchMusicCatalog } from './music.ts';
import {
  apiWriteRateLimiter,
  authRateLimiter,
  createRateLimitMiddleware,
  getClientIp,
} from './rateLimit.ts';
import {
  broadcastPlaybackOnly,
  broadcastRoomFullState,
  broadcastToRoom,
  getOnlineCountForRoom,
  getOnlineMembersForRoom,
  kickUserFromRoom,
  notifyRoomDeleted,
} from './realtime.ts';

dotenv.config();
seedInitialData();

export const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

const authLimiterMiddleware = createRateLimitMiddleware(
  authRateLimiter,
  (req) => getClientIp(req),
  'Too many authentication attempts. Please wait a minute and try again.'
);

const writeLimiterMiddleware = createRateLimitMiddleware(
  apiWriteRateLimiter,
  (req) => (req as AuthenticatedRequest).auth?.sub || getClientIp(req),
  'Too many actions in a short window. Please slow down.'
);

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120;
}

function isValidUsername(username: string): boolean {
  return /^[a-zA-Z0-9_]{3,24}$/.test(username);
}

function isSafeAudioUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith('/api/audio/sample/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// Health & sample audio endpoints
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, serverNowMs: Date.now() });
});

app.get('/api/audio/sample/:slug', serveSampleAudio);
app.get('/api/library', (_req, res) => {
  res.json({ tracks: STUDIO_LIBRARY });
});

// Multi-language & movie soundtrack search + saved songs endpoints
app.get('/api/music/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const language = sanitizeMusicLanguage(req.query.lang);
  try {
    const tracks = await searchMusicCatalog(q, language);
    res.json({ tracks, query: q, language });
  } catch {
    res.status(502).json({ error: 'Unable to search music catalog right now.' });
  }
});

app.get('/api/music/saved', requireAuth, (req: AuthenticatedRequest, res) => {
  const tracks = getSavedTracksForUser(req.auth!.sub);
  res.json({ tracks });
});

app.post('/api/music/saved', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const body = req.body as Record<string, unknown>;
  const id = typeof body.id === 'string' ? body.id.trim().slice(0, 80) : '';
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
  const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 140) : '';
  const album = typeof body.album === 'string' ? body.album.trim().slice(0, 140) : '';
  const genre = typeof body.genre === 'string' ? body.genre.trim().slice(0, 60) : 'Music';
  const audioUrl = typeof body.audioUrl === 'string' ? body.audioUrl.trim() : '';
  const coverUrl = typeof body.coverUrl === 'string' ? body.coverUrl.trim() : '';
  const durationSec =
    typeof body.durationSec === 'number' && Number.isFinite(body.durationSec)
      ? Math.max(5, Math.min(3600, Math.round(body.durationSec)))
      : 30;
  const rawLang = typeof body.language === 'string' ? body.language : 'English';
  const language = (
    (MUSIC_LANGUAGES as string[]).includes(rawLang) && rawLang !== 'All' ? rawLang : 'English'
  ) as MusicTrack['language'];
  const source: 'itunes' | 'studio' = body.source === 'studio' ? 'studio' : 'itunes';

  if (!id || !title || !artist || !isSafeAudioUrl(audioUrl)) {
    res.status(400).json({ error: 'Valid track metadata and audio URL are required.' });
    return;
  }

  const safeCover = isSafeImageUrl(coverUrl) ? coverUrl : STUDIO_LIBRARY[0].coverUrl;
  const saved = saveTrackForUser(req.auth!.sub, {
    id,
    title,
    artist,
    album: album || 'Single',
    language,
    genre: genre || 'Music',
    durationSec,
    audioUrl,
    coverUrl: safeCover,
    source,
  });

  res.status(201).json({ track: saved });
});

app.delete('/api/music/saved/:trackId', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const trackId = String(req.params.trackId || '').trim().slice(0, 80);
  if (!trackId) {
    res.status(400).json({ error: 'Track ID is required.' });
    return;
  }
  removeSavedTrackForUser(req.auth!.sub, trackId);
  res.json({ ok: true });
});

// Authentication routes
app.post('/api/auth/register', authLimiterMiddleware, (req, res) => {
  const { username, email, displayName, password } = req.body as Record<string, unknown>;
  if (
    typeof username !== 'string' ||
    typeof email !== 'string' ||
    typeof displayName !== 'string' ||
    typeof password !== 'string'
  ) {
    res.status(400).json({ error: 'All registration fields are required.' });
    return;
  }
  const cleanUser = username.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanDisplay = displayName.trim();

  if (!isValidUsername(cleanUser)) {
    res
      .status(400)
      .json({ error: 'Username must be 3–24 characters using letters, numbers, or underscores.' });
    return;
  }
  if (!isValidEmail(cleanEmail)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }
  if (cleanDisplay.length < 2 || cleanDisplay.length > 40) {
    res.status(400).json({ error: 'Display name must be between 2 and 40 characters.' });
    return;
  }
  if (password.length < 8 || password.length > 100) {
    res.status(400).json({ error: 'Password must be between 8 and 100 characters.' });
    return;
  }

  if (getUserByEmailOrUsername(cleanEmail) || getUserByEmailOrUsername(cleanUser)) {
    res.status(409).json({ error: 'An account with that email or username already exists.' });
    return;
  }

  const user = createUser({
    username: cleanUser,
    email: cleanEmail,
    displayName: cleanDisplay,
    passwordHash: hashPassword(password),
    isGuest: false,
  });

  const token = signAuthToken(user.id, false);
  setSessionCookie(req, res, token);
  res.status(201).json({ user: toUserPublic(user), token });
});

app.post('/api/auth/login', authLimiterMiddleware, (req, res) => {
  const { identifier, password } = req.body as Record<string, unknown>;
  if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim()) {
    res.status(400).json({ error: 'Email or username and password are required.' });
    return;
  }
  const user = getUserByEmailOrUsername(identifier);
  if (!user || user.is_guest === 1 || !verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials. Please check your email and password.' });
    return;
  }

  const token = signAuthToken(user.id, false);
  setSessionCookie(req, res, token);
  res.json({ user: toUserPublic(user), token });
});

app.post('/api/auth/guest', authLimiterMiddleware, (req, res) => {
  const { displayName } = req.body as Record<string, unknown>;
  const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
  if (cleanName.length < 2 || cleanName.length > 32) {
    res.status(400).json({ error: 'Guest display name must be 2–32 characters.' });
    return;
  }
  const suffix = crypto.randomBytes(3).toString('hex');
  const guestUsername = `guest_${suffix}`;
  const user = createUser({
    username: guestUsername,
    email: `${guestUsername}@guest.tuneroom.local`,
    displayName: cleanName,
    passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
    isGuest: true,
  });

  const token = signAuthToken(user.id, true);
  setSessionCookie(req, res, token);
  res.status(201).json({ user: toUserPublic(user), token });
});

app.post('/api/auth/upgrade-guest', requireAuth, authLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const currentUser = getUserById(req.auth!.sub);
  if (!currentUser) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (currentUser.is_guest !== 1) {
    res.status(400).json({ error: 'Account is already registered.' });
    return;
  }
  const { username, email, displayName, password } = req.body as Record<string, unknown>;
  if (
    typeof username !== 'string' ||
    typeof email !== 'string' ||
    typeof displayName !== 'string' ||
    typeof password !== 'string'
  ) {
    res.status(400).json({ error: 'All fields are required to upgrade your guest profile.' });
    return;
  }
  const cleanUser = username.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanDisplay = displayName.trim();
  if (!isValidUsername(cleanUser)) {
    res.status(400).json({ error: 'Username must be 3–24 alphanumeric or underscore characters.' });
    return;
  }
  if (!isValidEmail(cleanEmail)) {
    res.status(400).json({ error: 'Valid email address required.' });
    return;
  }
  if (cleanDisplay.length < 2 || cleanDisplay.length > 40) {
    res.status(400).json({ error: 'Display name must be 2–40 characters.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  const existingEmail = getUserByEmailOrUsername(cleanEmail);
  const existingUser = getUserByEmailOrUsername(cleanUser);
  if ((existingEmail && existingEmail.id !== currentUser.id) || (existingUser && existingUser.id !== currentUser.id)) {
    res.status(409).json({ error: 'That username or email is already taken.' });
    return;
  }

  const updated = upgradeGuestUser(currentUser.id, {
    username: cleanUser,
    email: cleanEmail,
    displayName: cleanDisplay,
    passwordHash: hashPassword(password),
  });
  const token = signAuthToken(currentUser.id, false);
  setSessionCookie(req, res, token);
  res.json({ user: toUserPublic(updated!), token });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', optionalAuth, (req: AuthenticatedRequest, res) => {
  if (!req.auth) {
    res.json({ user: null, token: null });
    return;
  }
  const user = getUserById(req.auth.sub);
  if (!user) {
    clearSessionCookie(req, res);
    res.json({ user: null, token: null });
    return;
  }
  const token = signAuthToken(user.id, user.is_guest === 1);
  res.json({ user: toUserPublic(user), token });
});

app.patch('/api/profile', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const { displayName, bio, avatarColor } = req.body as Record<string, unknown>;
  if (displayName !== undefined && (typeof displayName !== 'string' || displayName.trim().length < 2 || displayName.trim().length > 40)) {
    res.status(400).json({ error: 'Display name must be 2–40 characters.' });
    return;
  }
  if (bio !== undefined && (typeof bio !== 'string' || bio.trim().length > 200)) {
    res.status(400).json({ error: 'Bio must be 200 characters or fewer.' });
    return;
  }
  if (avatarColor !== undefined && (typeof avatarColor !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(avatarColor))) {
    res.status(400).json({ error: 'Invalid avatar color format.' });
    return;
  }
  const updated = updateUserProfile(req.auth!.sub, {
    displayName: typeof displayName === 'string' ? displayName : undefined,
    bio: typeof bio === 'string' ? bio : undefined,
    avatarColor: typeof avatarColor === 'string' ? avatarColor : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json({ user: toUserPublic(updated) });
});

// Room routes
app.get('/api/rooms/public', (_req, res) => {
  const rooms = listPublicRooms(getOnlineCountForRoom);
  res.json({ rooms });
});

app.get('/api/rooms/mine', requireAuth, (req: AuthenticatedRequest, res) => {
  const rooms = listUserRooms(req.auth!.sub, getOnlineCountForRoom);
  res.json({ rooms });
});

app.post('/api/rooms', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const { name, description, backgroundUrl, isPublic, playbackMode, allowGuestQueue, starterSlugs } =
    req.body as Record<string, unknown>;
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 60) {
    res.status(400).json({ error: 'Room name must be between 2 and 60 characters.' });
    return;
  }
  const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 220) : '';
  const cleanBg =
    typeof backgroundUrl === 'string' && isSafeImageUrl(backgroundUrl)
      ? backgroundUrl.trim()
      : DEFAULT_ROOM_BACKGROUND;
  const mode: PlaybackControlMode = playbackMode === 'host' ? 'host' : 'everyone';
  const slugs = Array.isArray(starterSlugs)
    ? starterSlugs.filter((s): s is string => typeof s === 'string').slice(0, 6)
    : [];

  const room = createRoom({
    name: name.trim(),
    description: cleanDesc,
    backgroundUrl: cleanBg,
    hostId: req.auth!.sub,
    isPublic: isPublic !== false,
    playbackMode: mode,
    allowGuestQueue: allowGuestQueue !== false,
    starterSlugs: slugs,
  });

  res.status(201).json({
    room: {
      id: room.id,
      code: room.code,
      name: room.name,
      backgroundUrl: room.background_url,
    },
  });
});

app.get('/api/rooms/:code', requireAuth, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found. Check the room code and try again.' });
    return;
  }
  const memberCheck = recordRoomMember(room.id, req.auth!.sub);
  if (memberCheck.banned) {
    res.status(403).json({ error: 'You were removed from this room by the host.' });
    return;
  }
  if (room.is_locked === 1 && room.host_id !== req.auth!.sub) {
    const members = getOnlineMembersForRoom(room.id, room.host_id);
    if (!members.some((m) => m.userId === req.auth!.sub)) {
      res.status(423).json({ error: 'This room is currently locked by the host.' });
      return;
    }
  }

  const members = getOnlineMembersForRoom(room.id, room.host_id);
  const user = getUserById(req.auth!.sub);
  if (!user) {
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  const host = getUserById(room.host_id);
  const allTracks = getRoomTracks(room.id, user.id);
  const currentTrack = allTracks.find((t) => t.id === room.current_track_id) ?? null;
  const queue = allTracks.filter((t) => t.status === 'queued');

  res.json({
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
      playbackMode: room.playback_mode === 'host' ? 'host' : 'everyone',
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
    members:
      members.length > 0
        ? members
        : [
            {
              userId: user.id,
              username: user.username,
              displayName: user.display_name,
              avatarColor: user.avatar_color,
              isGuest: user.is_guest === 1,
              isHost: user.id === room.host_id,
              joinedAt: room.created_at,
              tabCount: 1,
            },
          ],
    messages: getRoomMessages(room.id, 80),
    serverNowMs: Date.now(),
  });
});

// HTTP Playback Control fallback (supports serverless environments such as Vercel)
app.post('/api/rooms/:code/playback', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const user = getUserById(req.auth!.sub);
  if (!user) {
    res.status(401).json({ error: 'User not found.' });
    return;
  }
  if (room.playback_mode === 'host' && room.host_id !== user.id) {
    res.status(403).json({ error: 'Only the host can control playback in this room.' });
    return;
  }

  const { action, positionSec, repeatTrack, trackId } = req.body as Record<string, unknown>;
  const tracks = getRoomTracks(room.id, user.id);
  const currentTrack = tracks.find((t) => t.id === room.current_track_id);
  const maxDur = currentTrack?.durationSec ?? 300;
  const livePos =
    room.is_playing === 1
      ? Math.min(maxDur, room.playback_position_sec + Math.max(0, (Date.now() - room.playback_updated_at_ms) / 1000))
      : room.playback_position_sec;

  if (action === 'toggle_repeat') {
    const nextRepeat = typeof repeatTrack === 'boolean' ? repeatTrack : room.repeat_track !== 1;
    setRoomRepeatTrack(room.id, nextRepeat);
    broadcastRoomFullState(room.id);
  } else if (action === 'play') {
    const pos =
      typeof positionSec === 'number' && Number.isFinite(positionSec)
        ? Math.max(0, Math.min(maxDur, positionSec))
        : livePos;
    setRoomPlaybackState(room.id, { isPlaying: true, positionSec: pos });
    broadcastPlaybackOnly(room.id);
  } else if (action === 'pause') {
    const pos =
      typeof positionSec === 'number' && Number.isFinite(positionSec)
        ? Math.max(0, Math.min(maxDur, positionSec))
        : livePos;
    setRoomPlaybackState(room.id, { isPlaying: false, positionSec: pos });
    broadcastPlaybackOnly(room.id);
  } else if (action === 'seek') {
    const targetSec = Number(positionSec);
    if (!Number.isFinite(targetSec)) {
      res.status(400).json({ error: 'Valid positionSec required.' });
      return;
    }
    const clamped = Math.max(0, Math.min(maxDur, targetSec));
    setRoomPlaybackState(room.id, { isPlaying: room.is_playing === 1, positionSec: clamped });
    broadcastPlaybackOnly(room.id);
  } else if (action === 'next') {
    advanceRoomTrack(room.id, 'played');
    broadcastRoomFullState(room.id);
  } else if (action === 'report_error') {
    if (typeof trackId === 'string' && room.current_track_id === trackId) {
      advanceRoomTrack(room.id, 'failed');
      broadcastRoomFullState(room.id);
    }
  } else {
    res.status(400).json({ error: 'Unsupported playback action.' });
    return;
  }

  const updated = getRoomById(room.id)!;
  const members = getOnlineMembersForRoom(room.id, updated.host_id);
  res.json(
    buildRoomFullState(
      updated,
      members.length > 0
        ? members
        : [
            {
              userId: user.id,
              username: user.username,
              displayName: user.display_name,
              avatarColor: user.avatar_color,
              isGuest: user.is_guest === 1,
              isHost: user.id === updated.host_id,
              joinedAt: updated.created_at,
              tabCount: 1,
            },
          ],
      user.id
    )
  );
});

// HTTP Chat message fallback (supports serverless environments such as Vercel)
app.post('/api/rooms/:code/chat', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const user = getUserById(req.auth!.sub);
  if (!user) {
    res.status(401).json({ error: 'User not found.' });
    return;
  }
  if (room.chat_muted === 1 && room.host_id !== user.id) {
    res.status(403).json({ error: 'Chat is currently muted by the room host.' });
    return;
  }
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!content || content.length > 400) {
    res.status(400).json({ error: 'Message must be between 1 and 400 characters.' });
    return;
  }
  const saved = insertMessage({
    roomId: room.id,
    userId: user.id,
    username: user.username,
    displayName: user.display_name,
    avatarColor: user.avatar_color,
    content,
    kind: 'chat',
  });
  broadcastToRoom(room.id, { type: 'chat:message', payload: saved });
  res.status(201).json({ message: saved });
});

app.patch('/api/rooms/:code/settings', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  if (room.host_id !== req.auth!.sub) {
    res.status(403).json({ error: 'Only the room host can update room settings.' });
    return;
  }

  const {
    name,
    description,
    backgroundUrl,
    isPublic,
    isLocked,
    chatMuted,
    allowGuestQueue,
    playbackMode,
  } = req.body as Record<string, unknown>;

  if (name !== undefined && (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 60)) {
    res.status(400).json({ error: 'Room name must be 2–60 characters.' });
    return;
  }
  if (description !== undefined && (typeof description !== 'string' || description.trim().length > 220)) {
    res.status(400).json({ error: 'Description must be 220 characters or fewer.' });
    return;
  }
  if (backgroundUrl !== undefined && (typeof backgroundUrl !== 'string' || !isSafeImageUrl(backgroundUrl))) {
    res.status(400).json({ error: 'Please select a valid room background image.' });
    return;
  }

  const updated = updateRoomSettings(room.id, {
    name: typeof name === 'string' ? name : undefined,
    description: typeof description === 'string' ? description : undefined,
    backgroundUrl: typeof backgroundUrl === 'string' ? backgroundUrl : undefined,
    isPublic: typeof isPublic === 'boolean' ? isPublic : undefined,
    isLocked: typeof isLocked === 'boolean' ? isLocked : undefined,
    chatMuted: typeof chatMuted === 'boolean' ? chatMuted : undefined,
    allowGuestQueue: typeof allowGuestQueue === 'boolean' ? allowGuestQueue : undefined,
    playbackMode:
      playbackMode === 'host' || playbackMode === 'everyone' ? playbackMode : undefined,
  });

  broadcastRoomFullState(room.id);
  res.json({ room: updated });
});

app.post('/api/rooms/:code/transfer-host', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  if (room.host_id !== req.auth!.sub) {
    res.status(403).json({ error: 'Only the current host can transfer host controls.' });
    return;
  }
  const { targetUserId } = req.body as Record<string, unknown>;
  if (typeof targetUserId !== 'string' || !targetUserId) {
    res.status(400).json({ error: 'Target member is required.' });
    return;
  }
  const targetUser = getUserById(targetUserId);
  if (!targetUser) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }
  setRoomHost(room.id, targetUserId);
  const sysMsg = insertMessage({
    roomId: room.id,
    userId: targetUser.id,
    username: targetUser.username,
    displayName: targetUser.display_name,
    avatarColor: targetUser.avatar_color,
    content: `${targetUser.display_name} is now the room host.`,
    kind: 'system',
  });
  broadcastToRoom(room.id, { type: 'chat:message', payload: sysMsg });
  broadcastRoomFullState(room.id);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/kick', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  if (room.host_id !== req.auth!.sub) {
    res.status(403).json({ error: 'Only the host can remove members.' });
    return;
  }
  const { targetUserId } = req.body as Record<string, unknown>;
  if (typeof targetUserId !== 'string' || targetUserId === room.host_id) {
    res.status(400).json({ error: 'Invalid member selected.' });
    return;
  }
  const target = getUserById(targetUserId);
  if (target) {
    const sysMsg = insertMessage({
      roomId: room.id,
      userId: target.id,
      username: target.username,
      displayName: target.display_name,
      avatarColor: target.avatar_color,
      content: `${target.display_name} was removed from the room by the host.`,
      kind: 'system',
    });
    broadcastToRoom(room.id, { type: 'chat:message', payload: sysMsg });
  }
  kickUserFromRoom(room.id, targetUserId, 'You have been removed from this room by the host.');
  res.json({ ok: true });
});

app.delete('/api/rooms/:code', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  if (room.host_id !== req.auth!.sub) {
    res.status(403).json({ error: 'Only the room host can delete this room.' });
    return;
  }
  notifyRoomDeleted(room.id);
  deleteRoomById(room.id);
  res.json({ ok: true });
});

// Queue management routes
app.post('/api/rooms/:code/queue', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const user = getUserById(req.auth!.sub);
  if (!user) {
    res.status(401).json({ error: 'User not found.' });
    return;
  }
  if (room.allow_guest_queue === 0 && user.is_guest === 1 && room.host_id !== user.id) {
    res.status(403).json({ error: 'Guest queuing is disabled in this room.' });
    return;
  }

  const { studioSlug, title, artist, durationSec, audioUrl, coverUrl } = req.body as Record<
    string,
    unknown
  >;

  if (typeof studioSlug === 'string' && studioSlug.trim()) {
    const template = STUDIO_LIBRARY.find((t) => t.slug === studioSlug.trim());
    if (!template) {
      res.status(404).json({ error: 'Studio track not found.' });
      return;
    }
    const { track } = addTrackToRoom({
      roomId: room.id,
      title: template.title,
      artist: template.artist,
      durationSec: template.durationSec,
      audioUrl: template.audioUrl,
      coverUrl: template.coverUrl,
      addedById: user.id,
      addedByName: user.display_name,
    });
    broadcastRoomFullState(room.id);
    res.status(201).json({ track });
    return;
  }

  if (
    typeof title !== 'string' ||
    typeof artist !== 'string' ||
    typeof audioUrl !== 'string' ||
    title.trim().length < 1 ||
    title.trim().length > 140 ||
    artist.trim().length < 1 ||
    artist.trim().length > 140
  ) {
    res.status(400).json({ error: 'Track title, artist, and valid audio URL are required.' });
    return;
  }
  if (!isSafeAudioUrl(audioUrl)) {
    res.status(400).json({ error: 'Audio URL must start with http:// or https://.' });
    return;
  }
  const duration =
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec >= 5 && durationSec <= 3600
      ? Math.round(durationSec)
      : 120;
  const safeCover =
    typeof coverUrl === 'string' && isSafeImageUrl(coverUrl)
      ? coverUrl.trim()
      : STUDIO_LIBRARY[0].coverUrl;

  const { track } = addTrackToRoom({
    roomId: room.id,
    title: title.trim(),
    artist: artist.trim(),
    durationSec: duration,
    audioUrl: audioUrl.trim(),
    coverUrl: safeCover,
    addedById: user.id,
    addedByName: user.display_name,
  });

  broadcastRoomFullState(room.id);
  res.status(201).json({ track });
});

app.post('/api/rooms/:code/queue/:trackId/vote', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const { value } = req.body as Record<string, unknown>;
  if (value !== 1 && value !== -1) {
    res.status(400).json({ error: 'Vote value must be 1 or -1.' });
    return;
  }
  voteOnTrack(room.id, String(req.params.trackId || ''), req.auth!.sub, value);
  broadcastRoomFullState(room.id);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/queue/:trackId/reorder', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const { direction } = req.body as Record<string, unknown>;
  if (direction !== 'up' && direction !== 'down') {
    res.status(400).json({ error: 'Direction must be up or down.' });
    return;
  }
  reorderQueuedTrack(room.id, String(req.params.trackId || ''), direction);
  broadcastRoomFullState(room.id);
  res.json({ ok: true });
});

app.delete('/api/rooms/:code/queue/:trackId', requireAuth, writeLimiterMiddleware, (req: AuthenticatedRequest, res) => {
  const room = getRoomByCode(String(req.params.code || ''));
  if (!room) {
    res.status(404).json({ error: 'Room not found.' });
    return;
  }
  const trackId = String(req.params.trackId || '');
  const tracks = getRoomTracks(room.id);
  const target = tracks.find((t) => t.id === trackId);
  if (!target) {
    res.status(404).json({ error: 'Track not found in queue.' });
    return;
  }
  if (target.addedById !== req.auth!.sub && room.host_id !== req.auth!.sub) {
    res.status(403).json({ error: 'Only the host or the member who added this track can remove it.' });
    return;
  }
  if (target.status === 'playing') {
    res.status(400).json({ error: 'Use skip to move past the currently playing track.' });
    return;
  }
  removeTrackFromRoom(room.id, trackId);
  broadcastRoomFullState(room.id);
  res.json({ ok: true });
});

export default app;
