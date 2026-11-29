import type {
  ChatMessageItem,
  MusicLanguage,
  MusicTrack,
  PlaybackControlMode,
  RoomFullState,
  RoomSummary,
  StudioTrackTemplate,
  TrackItem,
  UserPublic,
} from '../shared/types';

let memoryToken: string | null = null;

export function setInMemoryToken(token: string | null): void {
  memoryToken = token;
}

export function getInMemoryToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('X-Requested-With', 'TuneRoom');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const trimmed = text.trim();
      data = {
        error: trimmed.startsWith('<')
          ? `Server returned ${res.status} error.`
          : trimmed.slice(0, 200),
      };
    }
  }

  if (!res.ok) {
    const message =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed with status ${res.status}`;
    throw new ApiError(message, res.status);
  }

  return data as T;
}

export const api = {
  getMe: () => request<{ user: UserPublic | null; token: string | null }>('/api/auth/me'),

  login: (identifier: string, password: string) =>
    request<{ user: UserPublic; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    }),

  register: (input: {
    username: string;
    email: string;
    displayName: string;
    password: string;
  }) =>
    request<{ user: UserPublic; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  joinGuest: (displayName: string) =>
    request<{ user: UserPublic; token: string }>('/api/auth/guest', {
      method: 'POST',
      body: JSON.stringify({ displayName }),
    }),

  upgradeGuest: (input: {
    username: string;
    email: string;
    displayName: string;
    password: string;
  }) =>
    request<{ user: UserPublic; token: string }>('/api/auth/upgrade-guest', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  updateProfile: (input: { displayName?: string; bio?: string; avatarColor?: string }) =>
    request<{ user: UserPublic }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  getLibrary: () => request<{ tracks: StudioTrackTemplate[] }>('/api/library'),

  searchMusic: (query: string, language: MusicLanguage = 'All') => {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    params.set('lang', language);
    return request<{ tracks: MusicTrack[]; query: string; language: MusicLanguage }>(
      `/api/music/search?${params.toString()}`
    );
  },

  getSavedTracks: () => request<{ tracks: MusicTrack[] }>('/api/music/saved'),

  saveTrack: (track: MusicTrack) =>
    request<{ track: MusicTrack }>('/api/music/saved', {
      method: 'POST',
      body: JSON.stringify(track),
    }),

  removeSavedTrack: (trackId: string) =>
    request<{ ok: boolean }>(`/api/music/saved/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    }),

  getPublicRooms: () => request<{ rooms: RoomSummary[] }>('/api/rooms/public'),

  getMyRooms: () => request<{ rooms: RoomSummary[] }>('/api/rooms/mine'),

  createRoom: (input: {
    name: string;
    description: string;
    backgroundUrl?: string;
    isPublic: boolean;
    playbackMode: PlaybackControlMode;
    allowGuestQueue: boolean;
    starterSlugs: string[];
  }) =>
    request<{ room: { id: string; code: string; name: string; backgroundUrl: string } }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getRoom: (code: string) =>
    request<RoomFullState>(`/api/rooms/${encodeURIComponent(code)}`),

  updateRoomSettings: (
    code: string,
    input: {
      name?: string;
      description?: string;
      backgroundUrl?: string;
      isPublic?: boolean;
      isLocked?: boolean;
      chatMuted?: boolean;
      allowGuestQueue?: boolean;
      playbackMode?: PlaybackControlMode;
    }
  ) =>
    request<{ room: unknown }>(`/api/rooms/${encodeURIComponent(code)}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  transferHost: (code: string, targetUserId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(code)}/transfer-host`, {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    }),

  kickMember: (code: string, targetUserId: string) =>
    request<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(code)}/kick`, {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    }),

  deleteRoom: (code: string) =>
    request<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    }),

  addTrack: (
    code: string,
    input:
      | { studioSlug: string }
      | {
          title: string;
          artist: string;
          durationSec: number;
          audioUrl: string;
          coverUrl?: string;
        }
  ) =>
    request<{ track: TrackItem }>(`/api/rooms/${encodeURIComponent(code)}/queue`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  voteTrack: (code: string, trackId: string, value: 1 | -1) =>
    request<{ ok: boolean }>(
      `/api/rooms/${encodeURIComponent(code)}/queue/${encodeURIComponent(trackId)}/vote`,
      {
        method: 'POST',
        body: JSON.stringify({ value }),
      }
    ),

  reorderTrack: (code: string, trackId: string, direction: 'up' | 'down') =>
    request<{ ok: boolean }>(
      `/api/rooms/${encodeURIComponent(code)}/queue/${encodeURIComponent(trackId)}/reorder`,
      {
        method: 'POST',
        body: JSON.stringify({ direction }),
      }
    ),

  removeTrack: (code: string, trackId: string) =>
    request<{ ok: boolean }>(
      `/api/rooms/${encodeURIComponent(code)}/queue/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' }
    ),

  controlPlayback: (
    code: string,
    input: {
      action: 'play' | 'pause' | 'seek' | 'next' | 'toggle_repeat' | 'report_error';
      positionSec?: number;
      repeatTrack?: boolean;
      trackId?: string;
    }
  ) =>
    request<RoomFullState>(`/api/rooms/${encodeURIComponent(code)}/playback`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  sendChat: (code: string, content: string) =>
    request<{ message: ChatMessageItem }>(`/api/rooms/${encodeURIComponent(code)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
};
