import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Crown,
  Home,
  Link2,
  Lock,
  MessageSquare,
  MicOff,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat1,
  Search,
  Send,
  Settings,
  SkipForward,
  Trash2,
  ThumbsDown,
  ThumbsUp,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MUSIC_LANGUAGES,
  REACTION_EMOJIS,
  STUDIO_LIBRARY,
  type ChatMessageItem,
  type MusicLanguage,
  type MusicTrack,
  type ReactionBurst,
  type RoomFullState,
} from '../shared/types';
import { useAuth } from '../context/AuthContext';
import { ApiError, api } from '../lib/api';
import { formatClockTime, formatDuration, getInitials } from '../lib/format';
import { ArtworkImage } from '../components/ArtworkImage';
import { AuthPage } from './AuthPage';

interface RoomPageProps {
  code: string;
  navigate: (path: string) => void;
}

export function RoomPage({ code, navigate }: RoomPageProps) {
  const { user, token, loading: authLoading } = useAuth();

  const [roomState, setRoomState] = useState<RoomFullState | null>(null);
  const [loadingRoom, setLoadingRoom] = useState(true);
  const [fatalError, setFatalError] = useState<{ code: string; message: string } | null>(null);
  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'reconnecting' | 'http'>('connecting');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [driftMs, setDriftMs] = useState<number>(0);

  // Audio & player UI state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const clockOffsetRef = useRef<number>(0);
  const lastSeqRef = useRef<number>(0);
  const lastLoadedTrackIdRef = useRef<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wsConnectedOnceRef = useRef<boolean>(false);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const isSeekingRef = useRef<boolean>(false);

  const [displayPosSec, setDisplayPosSec] = useState<number>(0);
  const [volume, setVolume] = useState<number>(0.85);
  const [muted, setMuted] = useState<boolean>(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);

  // Right panel & modals
  const [sideTab, setSideTab] = useState<'chat' | 'members'>('chat');
  const [chatInput, setChatInput] = useState('');
  const [reactions, setReactions] = useState<ReactionBurst[]>([]);
  const [toast, setToast] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Add track modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addTab, setAddTab] = useState<'search' | 'library' | 'custom'>('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLang, setSearchLang] = useState<MusicLanguage>('All');
  const [searchResults, setSearchResults] = useState<MusicTrack[]>([]);
  const [searchingMusic, setSearchingMusic] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customArtist, setCustomArtist] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [customDuration, setCustomDuration] = useState('120');
  const [addingTrack, setAddingTrack] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((message: string, type: 'error' | 'info' = 'info') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const fetchInitialRoom = useCallback(async () => {
    if (!user) return;
    setLoadingRoom(true);
    setFatalError(null);
    try {
      const data = await api.getRoom(code);
      clockOffsetRef.current = data.serverNowMs - Date.now();
      lastSeqRef.current = data.playback.seq;
      setRoomState(data);
    } catch (err) {
      if (err instanceof ApiError) {
        const errCode =
          err.status === 404
            ? 'NOT_FOUND'
            : err.status === 423
            ? 'LOCKED'
            : err.status === 403
            ? 'BANNED'
            : 'ERROR';
        setFatalError({ code: errCode, message: err.message });
      } else {
        setFatalError({ code: 'ERROR', message: 'Unable to load room. Check your connection.' });
      }
    } finally {
      setLoadingRoom(false);
    }
  }, [code, user]);

  useEffect(() => {
    if (!authLoading && user) {
      void fetchInitialRoom();
    }
  }, [authLoading, user, fetchInitialRoom]);

  // Connect & maintain WebSocket with exponential backoff + ping/pong clock sync
  useEffect(() => {
    if (!user || !token || fatalError) return;

    let unmounted = false;
    let pingInterval: number | null = null;

    const connect = () => {
      if (unmounted) return;
      setWsStatus(reconnectAttemptRef.current === 0 ? 'connecting' : 'reconnecting');

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) {
          ws.close();
          return;
        }
        wsConnectedOnceRef.current = true;
        reconnectAttemptRef.current = 0;
        setWsStatus('connected');
        ws.send(JSON.stringify({ type: 'sync:ping', payload: { clientSendMs: Date.now() } }));
        ws.send(JSON.stringify({ type: 'room:join', payload: { code } }));

        pingInterval = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'sync:ping', payload: { clientSendMs: Date.now() } }));
          }
        }, 10_000);
      };

      ws.onmessage = (event) => {
        let msg: { type: string; payload: unknown };
        try {
          msg = JSON.parse(String(event.data)) as { type: string; payload: unknown };
        } catch {
          return;
        }

        if (msg.type === 'sync:pong') {
          const p = msg.payload as { clientSendMs: number; serverNowMs: number };
          const now = Date.now();
          const rtt = Math.max(0, now - p.clientSendMs);
          const sampleOffset = p.serverNowMs + rtt / 2 - now;
          setRttMs(rtt);
          if (clockOffsetRef.current === 0) {
            clockOffsetRef.current = sampleOffset;
          } else {
            clockOffsetRef.current = clockOffsetRef.current * 0.7 + sampleOffset * 0.3;
          }
          return;
        }

        if (msg.type === 'room:state') {
          const next = msg.payload as RoomFullState;
          lastSeqRef.current = next.playback.seq;
          setRoomState(next);
          return;
        }

        if (msg.type === 'playback:state') {
          const pb = msg.payload as RoomFullState['playback'] & { serverNowMs?: number };
          if (pb.seq < lastSeqRef.current) return;
          lastSeqRef.current = pb.seq;
          setRoomState((prev) => (prev ? { ...prev, playback: pb } : prev));
          return;
        }

        if (msg.type === 'chat:message') {
          const chatMsg = msg.payload as ChatMessageItem;
          setRoomState((prev) => {
            if (!prev) return prev;
            if (prev.messages.some((m) => m.id === chatMsg.id)) return prev;
            return { ...prev, messages: [...prev.messages.slice(-99), chatMsg] };
          });
          return;
        }

        if (msg.type === 'reaction:burst') {
          const burst = msg.payload as ReactionBurst;
          setReactions((prev) => [...prev.slice(-18), burst]);
          window.setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== burst.id));
          }, 2500);
          return;
        }

        if (msg.type === 'toast:error') {
          const err = msg.payload as { message: string };
          showToast(err.message, 'error');
          return;
        }

        if (msg.type === 'room:error') {
          const err = msg.payload as { code: string; message: string };
          setFatalError(err);
          return;
        }

        if (msg.type === 'room:kicked' || msg.type === 'room:deleted') {
          const info = msg.payload as { message: string };
          setFatalError({
            code: msg.type === 'room:deleted' ? 'DELETED' : 'KICKED',
            message: info.message,
          });
        }
      };

      ws.onclose = () => {
        if (pingInterval) {
          clearInterval(pingInterval);
          pingInterval = null;
        }
        wsRef.current = null;
        if (unmounted) return;
        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current += 1;

        // If WebSocket cannot connect at all (e.g. serverless hosts like Vercel), fall back cleanly to HTTP polling
        if (!wsConnectedOnceRef.current && attempt >= 1) {
          setWsStatus('http');
          return;
        }

        setWsStatus('reconnecting');
        const delay = Math.min(8000, 1000 * Math.pow(2, attempt));
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (pingInterval) clearInterval(pingInterval);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        try {
          if (wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'room:leave', payload: {} }));
          }
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [user, token, code, fatalError, showToast]);

  // HTTP polling sync when running in serverless HTTP mode
  useEffect(() => {
    if (wsStatus !== 'http' || !user || fatalError) return;
    const poll = window.setInterval(async () => {
      try {
        const next = await api.getRoom(code);
        clockOffsetRef.current = next.serverNowMs - Date.now();
        lastSeqRef.current = next.playback.seq;
        setRoomState(next);
      } catch {
        // Keep current room state on transient polling blip
      }
    }, 3000);
    return () => window.clearInterval(poll);
  }, [wsStatus, user, code, fatalError]);

  // Helper: calculate authoritative live position from server state + clock offset
  const getExpectedPositionSec = useCallback((state: RoomFullState): number => {
    const dur = state.currentTrack?.durationSec ?? 0;
    if (!state.playback.isPlaying) {
      return Math.min(dur || 9999, Math.max(0, state.playback.positionSec));
    }
    const serverNow = Date.now() + clockOffsetRef.current;
    const elapsed = Math.max(0, (serverNow - state.playback.updatedAtMs) / 1000);
    return Math.min(dur || 9999, Math.max(0, state.playback.positionSec + elapsed));
  }, []);

  // Synchronize HTMLAudioElement to authoritative server state
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !roomState) return;

    audio.volume = muted ? 0 : volume;

    if (!roomState.currentTrack) {
      audio.pause();
      if (lastLoadedTrackIdRef.current !== null) {
        audio.removeAttribute('src');
        audio.load();
        lastLoadedTrackIdRef.current = null;
      }
      setDisplayPosSec(0);
      return;
    }

    const track = roomState.currentTrack;
    const expected = getExpectedPositionSec(roomState);

    if (lastLoadedTrackIdRef.current !== track.id) {
      lastLoadedTrackIdRef.current = track.id;
      audio.src = track.audioUrl;
      audio.playbackRate = 1.0;
      const seekOnReady = () => {
        const target = getExpectedPositionSec(roomState);
        try {
          audio.currentTime = target;
        } catch {
          // ignore before metadata
        }
        if (roomState.playback.isPlaying) {
          audio
            .play()
            .then(() => setAutoplayBlocked(false))
            .catch(() => setAutoplayBlocked(true));
        }
      };
      audio.addEventListener('loadedmetadata', seekOnReady, { once: true });
      audio.load();
      setDisplayPosSec(expected);
      return;
    }

    if (roomState.playback.isPlaying) {
      if (Math.abs(audio.currentTime - expected) > 1.2) {
        try {
          audio.currentTime = expected;
        } catch {
          // ignore
        }
      }
      if (audio.paused) {
        audio
          .play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      }
    } else {
      if (!audio.paused) {
        audio.pause();
      }
      if (Math.abs(audio.currentTime - expected) > 0.25) {
        try {
          audio.currentTime = expected;
        } catch {
          // ignore
        }
      }
      setDisplayPosSec(expected);
    }
  }, [roomState, volume, muted, getExpectedPositionSec]);

  // Continuous 250ms drift-correction & playhead UI ticker
  useEffect(() => {
    if (!roomState || !roomState.currentTrack) return;

    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      const expected = getExpectedPositionSec(roomState);
      if (!isSeekingRef.current) {
        setDisplayPosSec(expected);
      }

      if (!audio || !roomState.playback.isPlaying || autoplayBlocked) {
        setDriftMs(0);
        return;
      }

      if (audio.readyState < 2) return;

      const driftSec = audio.currentTime - expected;
      setDriftMs(Math.round(driftSec * 1000));

      if (Math.abs(driftSec) > 1.5) {
        try {
          audio.currentTime = expected;
          audio.playbackRate = 1.0;
        } catch {
          // ignore
        }
      } else if (Math.abs(driftSec) > 0.35) {
        audio.playbackRate = driftSec > 0 ? 0.96 : 1.04;
      } else if (audio.playbackRate !== 1.0) {
        audio.playbackRate = 1.0;
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [roomState, autoplayBlocked, getExpectedPositionSec]);

  // Auto-scroll chat to newest message
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [roomState?.messages.length]);

  const isWsOpen = () => wsRef.current?.readyState === WebSocket.OPEN;

  const sendRestPlayback = async (input: {
    action: 'play' | 'pause' | 'seek' | 'next' | 'toggle_repeat' | 'report_error';
    positionSec?: number;
    repeatTrack?: boolean;
    trackId?: string;
  }) => {
    if (!roomState) return;
    try {
      const next = await api.controlPlayback(roomState.room.code, input);
      clockOffsetRef.current = next.serverNowMs - Date.now();
      lastSeqRef.current = next.playback.seq;
      setRoomState(next);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to sync playback action.', 'error');
    }
  };

  const handleEnableAutoplay = () => {
    const audio = audioRef.current;
    if (!audio || !roomState) return;
    const expected = getExpectedPositionSec(roomState);
    try {
      audio.currentTime = expected;
    } catch {
      // ignore
    }
    audio
      .play()
      .then(() => setAutoplayBlocked(false))
      .catch(() => showToast('Click Play to start synchronized audio.', 'error'));
  };

  const isHost = useMemo(
    () => Boolean(user && roomState && roomState.room.hostId === user.id),
    [user, roomState]
  );

  const canControlPlayback = useMemo(() => {
    if (!roomState || !user) return false;
    return roomState.room.playbackMode === 'everyone' || isHost;
  }, [roomState, user, isHost]);

  const handlePlayPause = () => {
    if (!roomState || !roomState.currentTrack) return;
    if (!canControlPlayback) {
      showToast('Only the host can control playback in this room.', 'error');
      return;
    }
    const currentPos = getExpectedPositionSec(roomState);
    const action = roomState.playback.isPlaying ? 'pause' : 'play';
    if (action === 'play') setAutoplayBlocked(false);
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: `playback:${action}`, payload: { positionSec: currentPos } }));
    } else {
      void sendRestPlayback({ action, positionSec: currentPos });
    }
  };

  const handleSeek = (nextSec: number) => {
    if (!roomState || !roomState.currentTrack) return;
    if (!canControlPlayback) {
      showToast('Only the host can seek in this room.', 'error');
      return;
    }
    setDisplayPosSec(nextSec);
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'playback:seek', payload: { positionSec: nextSec } }));
    } else {
      void sendRestPlayback({ action: 'seek', positionSec: nextSec });
    }
  };

  const handleNext = () => {
    if (!roomState || !roomState.currentTrack) return;
    if (!canControlPlayback) {
      showToast('Only the host can skip tracks in this room.', 'error');
      return;
    }
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'playback:next', payload: {} }));
    } else {
      void sendRestPlayback({ action: 'next' });
    }
  };

  const handleToggleRepeat = () => {
    if (!roomState) return;
    if (!canControlPlayback) {
      showToast('Only the host can change repeat mode in this room.', 'error');
      return;
    }
    const nextRepeat = !roomState.room.repeatTrack;
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'playback:toggle_repeat', payload: { repeatTrack: nextRepeat } }));
    } else {
      void sendRestPlayback({ action: 'toggle_repeat', repeatTrack: nextRepeat });
    }
  };

  const handleAudioError = () => {
    if (!roomState?.currentTrack) return;
    showToast(`"${roomState.currentTrack.title}" failed to load — skipping.`, 'error');
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'track:report_error', payload: { trackId: roomState.currentTrack.id } }));
    } else {
      void sendRestPlayback({ action: 'report_error', trackId: roomState.currentTrack.id });
    }
  };

  const handleAudioEnded = () => {
    if (!roomState?.currentTrack || isWsOpen()) return;
    if (roomState.room.repeatTrack) {
      void sendRestPlayback({ action: 'play', positionSec: 0 });
    } else {
      void sendRestPlayback({ action: 'next' });
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !roomState) return;
    const text = chatInput.trim();
    setChatInput('');
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'chat:send', payload: { content: text } }));
    } else {
      try {
        const res = await api.sendChat(roomState.room.code, text);
        setRoomState((prev) =>
          prev && !prev.messages.some((m) => m.id === res.message.id)
            ? { ...prev, messages: [...prev.messages.slice(-99), res.message] }
            : prev
        );
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Unable to send message.', 'error');
      }
    }
  };

  const handleSendReaction = (emoji: string) => {
    if (isWsOpen()) {
      wsRef.current!.send(JSON.stringify({ type: 'reaction:send', payload: { emoji } }));
    } else if (user) {
      const burst: ReactionBurst = {
        id: `${Date.now()}-${Math.random()}`,
        emoji,
        userId: user.id,
        displayName: user.displayName,
        xPercent: 12 + Math.random() * 76,
        createdAt: Date.now(),
      };
      setReactions((prev) => [...prev.slice(-18), burst]);
      window.setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== burst.id));
      }, 2500);
    }
  };

  const runModalMusicSearch = useCallback(async (qText: string, lang: MusicLanguage) => {
    setSearchingMusic(true);
    try {
      const res = await api.searchMusic(qText, lang);
      setSearchResults(res.tracks);
    } catch {
      showToast('Could not search songs right now.', 'error');
    } finally {
      setSearchingMusic(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (addModalOpen && addTab === 'search' && searchResults.length === 0) {
      void runModalMusicSearch('', 'All');
    }
  }, [addModalOpen, addTab, searchResults.length, runModalMusicSearch]);

  const handleAddSearchedTrack = async (item: MusicTrack) => {
    if (!roomState) return;
    setAddingTrack(true);
    try {
      await api.addTrack(roomState.room.code, {
        title: item.title.slice(0, 140),
        artist: item.artist.slice(0, 140),
        durationSec: item.durationSec || 30,
        audioUrl: item.audioUrl,
        coverUrl: item.coverUrl,
      });
      showToast(`Added "${item.title}" to queue.`, 'info');
      setAddModalOpen(false);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to add track.', 'error');
    } finally {
      setAddingTrack(false);
    }
  };

  const handleAddStudioTrack = async (slug: string) => {
    if (!roomState) return;
    setAddingTrack(true);
    try {
      await api.addTrack(roomState.room.code, { studioSlug: slug });
      showToast('Track added to queue.', 'info');
      setAddModalOpen(false);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to add track.', 'error');
    } finally {
      setAddingTrack(false);
    }
  };

  const handleAddCustomTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomState) return;
    if (!customTitle.trim() || !customArtist.trim() || !customUrl.trim()) {
      showToast('Title, artist, and audio URL are required.', 'error');
      return;
    }
    setAddingTrack(true);
    try {
      await api.addTrack(roomState.room.code, {
        title: customTitle.trim(),
        artist: customArtist.trim(),
        audioUrl: customUrl.trim(),
        durationSec: Math.max(10, Math.min(3600, Number(customDuration) || 120)),
      });
      setCustomTitle('');
      setCustomArtist('');
      setCustomUrl('');
      showToast('Custom track added to queue.', 'info');
      setAddModalOpen(false);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to add track.', 'error');
    } finally {
      setAddingTrack(false);
    }
  };

  const handleVote = async (trackId: string, value: 1 | -1) => {
    if (!roomState) return;
    try {
      await api.voteTrack(roomState.room.code, trackId, value);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Vote failed.', 'error');
    }
  };

  const handleReorder = async (trackId: string, direction: 'up' | 'down') => {
    if (!roomState) return;
    try {
      await api.reorderTrack(roomState.room.code, trackId, direction);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Reorder failed.', 'error');
    }
  };

  const handleRemoveTrack = async (trackId: string) => {
    if (!roomState) return;
    try {
      await api.removeTrack(roomState.room.code, trackId);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not remove track.', 'error');
    }
  };

  const handleHostToggleSetting = async (patch: { isLocked?: boolean; chatMuted?: boolean }) => {
    if (!roomState || !isHost) return;
    try {
      await api.updateRoomSettings(roomState.room.code, patch);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Could not update room.', 'error');
    }
  };

  const handleKick = async (targetUserId: string) => {
    if (!roomState || !isHost) return;
    try {
      await api.kickMember(roomState.room.code, targetUserId);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to remove member.', 'error');
    }
  };

  const handleTransferHost = async (targetUserId: string) => {
    if (!roomState || !isHost) return;
    try {
      await api.transferHost(roomState.room.code, targetUserId);
      showToast('Host control transferred.', 'info');
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Failed to transfer host.', 'error');
    }
  };

  const copyCode = () => {
    if (!roomState) return;
    void navigator.clipboard.writeText(roomState.room.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  const copyInviteLink = () => {
    if (!roomState) return;
    const url = `${window.location.origin}/room/${encodeURIComponent(roomState.room.code)}`;
    void navigator.clipboard.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  // Gate unauthenticated invite link visitors directly into Guest / Sign In
  if (!authLoading && !user) {
    return (
      <div className="relative min-h-[calc(100vh-4rem)] bg-[#071414] overflow-x-hidden">
        <div className="pointer-events-none fixed inset-0 top-16 z-0" aria-hidden="true">
          <ArtworkImage
            src="/src/assets/images/coastal_acoustic_session_1795437543830.jpg"
            alt=""
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-[#071414]/72" />
        </div>
        <div className="relative z-10 mx-auto max-w-4xl px-4 pt-8 text-center">
          <p className="text-xs font-mono font-bold text-[#5EEAD4]">
            ROOM INVITE · {code.toUpperCase()}
          </p>
          <p className="mt-1 text-sm text-slate-200">
            Enter a guest name or sign in to sync directly with this room.
          </p>
        </div>
        <div className="relative z-10">
          <AuthPage
            initialMode="guest"
            redirectTo={`/room/${encodeURIComponent(code)}`}
            navigate={navigate}
            transparent
          />
        </div>
      </div>
    );
  }

  if (fatalError) {
    return (
      <div className="relative min-h-[calc(100vh-4rem)] bg-[#071414] px-4 py-20 overflow-x-hidden">
        <div className="pointer-events-none fixed inset-0 top-16 z-0" aria-hidden="true">
          <ArtworkImage
            src="/src/assets/images/coastal_acoustic_session_1795437543830.jpg"
            alt=""
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-[#071414]/72" />
        </div>
        <div className="relative z-10 mx-auto max-w-xl rounded-xl border border-white/20 bg-white/95 backdrop-blur-md p-8 text-center shadow-xl">
          <AlertCircle className="w-10 h-10 text-[#C81E1E] mx-auto mb-3" />
          <h1 className="font-display text-2xl font-bold text-[#1E262B]">
            {fatalError.code === 'NOT_FOUND'
              ? 'Room Not Found'
              : fatalError.code === 'LOCKED'
              ? 'Room Is Locked'
              : fatalError.code === 'DELETED'
              ? 'Room Closed'
              : 'Access Unavailable'}
          </h1>
          <p className="mt-2 text-sm text-[#4B5563]">{fatalError.message}</p>
          <div className="mt-6 flex items-center justify-center gap-3">
            {fatalError.code === 'LOCKED' && (
              <button
                type="button"
                onClick={() => void fetchInitialRoom()}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-[#1E262B] hover:border-[#32BEB9] cursor-pointer"
              >
                Try Again
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/dashboard')}
              className="rounded-lg bg-[#32BEB9] px-5 py-2 text-sm font-bold text-[#062928] hover:bg-[#2DA097] cursor-pointer"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loadingRoom || !roomState) {
    return (
      <div className="relative min-h-[calc(100vh-4rem)] bg-[#071414] overflow-x-hidden">
        <div className="pointer-events-none fixed inset-0 top-16 z-0" aria-hidden="true">
          <ArtworkImage
            src="/src/assets/images/coastal_acoustic_session_1795437543830.jpg"
            alt=""
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-[#071414]/72" />
        </div>
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <div className="h-14 rounded-xl border border-white/20 bg-white/80 animate-pulse mb-6" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 h-96 rounded-xl border border-white/20 bg-white/80 animate-pulse" />
            <div className="lg:col-span-4 h-96 rounded-xl border border-white/20 bg-white/80 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  const { room, playback, currentTrack, queue, members, messages } = roomState;
  const duration = currentTrack?.durationSec ?? 0;

  return (
    <div className="relative min-h-[calc(100vh-4rem)] bg-[#071414] overflow-x-hidden">
      {/* Visible full-room music background image from host's selected studio preset */}
      <div className="pointer-events-none fixed inset-0 top-16 z-0" aria-hidden="true">
        <ArtworkImage
          src={room.backgroundUrl || '/src/assets/images/coastal_acoustic_session_1795437543830.jpg'}
          alt=""
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-[#071414]/65" />
      </div>

      <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
        <audio ref={audioRef} preload="auto" onError={handleAudioError} onEnded={handleAudioEnded} />

        {/* Toast Notification */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-5 right-5 z-50 flex items-center gap-2.5 rounded-lg border px-4 py-3 text-sm shadow-lg ${
              toast.type === 'error'
                ? 'border-red-200 bg-red-50 text-[#B91C1C]'
                : 'border-[#32BEB9] bg-white text-[#1E262B]'
            }`}
          >
            <span>{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-[#1E262B] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Disconnected / Reconnecting Banner */}
        {wsStatus === 'reconnecting' && (
          <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[#CB61A5]/50 bg-[#FDF2F8] px-4 py-3 text-sm text-[#831843]">
            <div className="flex items-center gap-2.5">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>Connection lost — reconnecting automatically. Playback will re-sync on restore.</span>
            </div>
            <button
              type="button"
              onClick={() => void fetchInitialRoom()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#CB61A5]/50 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#FCE7F3] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sync Now</span>
            </button>
          </div>
        )}

        {/* Room Stage Header with Host-Chosen Background Image */}
        <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-[#0B1717] p-5 sm:p-6 text-white">
          <ArtworkImage
            src={room.backgroundUrl}
            alt={room.name}
            className="absolute inset-0 h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#071414]/95 via-[#071414]/80 to-[#071414]/65" />

          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-2.5">
                <button
                  type="button"
                  onClick={() => navigate('/dashboard')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/30 bg-white/95 px-3 py-1.5 text-xs font-bold text-[#062928] hover:bg-[#32BEB9] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Dashboard</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/30 bg-white/15 backdrop-blur-xs px-3 py-1.5 text-xs font-semibold text-white hover:bg-white hover:text-[#062928] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>Home</span>
                </button>
                <span className="text-xs font-mono font-bold text-[#5EEAD4] ml-1">
                  {room.code}
                </span>
                {room.isLocked && (
                  <>
                    <span className="text-xs text-slate-300">·</span>
                    <span className="text-xs text-[#F9A8D4] font-semibold inline-flex items-center gap-1">
                      <Lock className="w-3 h-3" /> Locked
                    </span>
                  </>
                )}
                {room.chatMuted && (
                  <>
                    <span className="text-xs text-slate-300">·</span>
                    <span className="text-xs text-[#F9A8D4] font-semibold inline-flex items-center gap-1">
                      <MicOff className="w-3 h-3" /> Chat Muted
                    </span>
                  </>
                )}
              </div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white truncate">
                {room.name}
              </h1>
              <p className="mt-0.5 text-xs sm:text-sm text-slate-200 truncate">
                {room.description
                  ? `${room.description} · Host: ${room.hostName}`
                  : `Host: ${room.hostName} · Synced across every connected device`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={copyCode}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/95 px-3 py-2 text-xs font-mono font-semibold text-[#1E262B] hover:border-[#32BEB9] transition-colors whitespace-nowrap cursor-pointer"
              >
                {copiedCode ? (
                  <Check className="w-3.5 h-3.5 text-[#16807B]" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#64748B]" />
                )}
                <span>{copiedCode ? 'Copied Code' : room.code}</span>
              </button>

              <button
                type="button"
                onClick={copyInviteLink}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/95 px-3 py-2 text-xs font-semibold text-[#1E262B] hover:border-[#32BEB9] transition-colors whitespace-nowrap cursor-pointer"
              >
                {copiedLink ? (
                  <Check className="w-3.5 h-3.5 text-[#16807B]" />
                ) : (
                  <Link2 className="w-3.5 h-3.5 text-[#64748B]" />
                )}
                <span>{copiedLink ? 'Invite Copied' : 'Copy Invite Link'}</span>
              </button>

              {isHost && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleHostToggleSetting({ isLocked: !room.isLocked })}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      room.isLocked
                        ? 'border-[#CB61A5] bg-[#FDF2F8] text-[#B3428B]'
                        : 'border-white/25 bg-white/95 text-[#1E262B] hover:border-[#32BEB9]'
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{room.isLocked ? 'Unlock' : 'Lock'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleHostToggleSetting({ chatMuted: !room.chatMuted })}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      room.chatMuted
                        ? 'border-[#CB61A5] bg-[#FDF2F8] text-[#B3428B]'
                        : 'border-white/25 bg-white/95 text-[#1E262B] hover:border-[#32BEB9]'
                    }`}
                  >
                    <MicOff className="w-3.5 h-3.5" />
                    <span>{room.chatMuted ? 'Unmute Chat' : 'Mute Chat'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate(`/room/${encodeURIComponent(room.code)}/settings`)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#32BEB9] px-3 py-2 text-xs font-bold text-[#062928] hover:bg-[#2DA097] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Room Settings</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Main Workspace Grid */}
        <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left/Center Stage: Player + Queue */}
          <div className="lg:col-span-8 space-y-6">
            {/* Synchronized Player */}
            <div className="relative overflow-hidden rounded-xl border border-white/20 bg-white/95 backdrop-blur-md p-5 sm:p-6 shadow-xl">
              {/* Floating Emoji Reactions Layer */}
              <div
                className="pointer-events-none absolute inset-0 overflow-hidden z-20"
                aria-hidden="true"
              >
                {reactions.map((r) => (
                  <div
                    key={r.id}
                    className="animate-reaction-float absolute bottom-10 flex flex-col items-center"
                    style={{ left: `${r.xPercent}%` }}
                  >
                    <span className="text-2xl sm:text-3xl drop-shadow">{r.emoji}</span>
                    <span className="text-[10px] font-semibold text-[#1E262B] bg-white/90 border border-slate-200 px-1.5 py-0.5 rounded mt-0.5">
                      {r.displayName}
                    </span>
                  </div>
                ))}
              </div>

              {autoplayBlocked && playback.isPlaying && currentTrack && (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-[#32BEB9] bg-[#E8F8F7] px-4 py-2.5 text-sm text-[#0E5955]">
                  <span>Browser paused initial audio. Tap to join the live beat in sync.</span>
                  <button
                    type="button"
                    onClick={handleEnableAutoplay}
                    className="rounded-md bg-[#32BEB9] px-3 py-1.5 text-xs font-bold text-[#062928] hover:bg-[#2DA097] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Enable Audio Sync
                  </button>
                </div>
              )}

              {currentTrack ? (
                <div className="flex flex-col sm:flex-row gap-6 items-start sm:items-center">
                  <div className="relative w-32 h-32 sm:w-40 sm:h-40 rounded-xl overflow-hidden border border-slate-200 shrink-0">
                    <ArtworkImage
                      src={currentTrack.coverUrl}
                      alt={currentTrack.title}
                      className="w-full h-full object-cover"
                    />
                  </div>

                  <div className="flex-1 min-w-0 w-full">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B] mb-1.5">
                      <span>
                        {playback.isPlaying ? 'Playing Now' : 'Paused'} · Added by{' '}
                        {currentTrack.addedByName}
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-[#16807B]">
                        {wsStatus === 'connected'
                          ? `Synced${rttMs !== null ? ` · RTT ${rttMs}ms` : ''}${
                              Math.abs(driftMs) > 0
                                ? ` · Δ${driftMs > 0 ? '+' : ''}${driftMs}ms`
                                : ''
                            }`
                          : wsStatus === 'http'
                          ? 'Live HTTP Sync'
                          : wsStatus === 'connecting'
                          ? 'Connecting...'
                          : 'Reconnecting...'}
                      </span>
                    </div>

                    <h2 className="font-display text-xl sm:text-2xl font-bold text-[#1E262B] truncate">
                      {currentTrack.title}
                    </h2>
                    <p className="text-sm text-[#4B5563] truncate">{currentTrack.artist}</p>

                    {/* Scrubber */}
                    <div className="mt-5">
                      <input
                        type="range"
                        aria-label="Seek track position"
                        min={0}
                        max={duration || 100}
                        step={0.5}
                        disabled={!canControlPlayback}
                        value={Math.min(duration || 100, displayPosSec)}
                        onMouseDown={() => {
                          isSeekingRef.current = true;
                        }}
                        onTouchStart={() => {
                          isSeekingRef.current = true;
                        }}
                        onChange={(e) => setDisplayPosSec(Number(e.target.value))}
                        onMouseUp={(e) => {
                          isSeekingRef.current = false;
                          handleSeek(Number((e.target as HTMLInputElement).value));
                        }}
                        onTouchEnd={(e) => {
                          isSeekingRef.current = false;
                          handleSeek(Number((e.target as HTMLInputElement).value));
                        }}
                        className="w-full accent-[#32BEB9] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      />
                      <div className="mt-1 flex items-center justify-between text-xs font-mono text-[#64748B] tabular-nums">
                        <span>{formatDuration(displayPosSec)}</span>
                        <span>{formatDuration(duration)}</span>
                      </div>
                    </div>

                    {/* Transport & Volume Controls */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handlePlayPause}
                          disabled={!canControlPlayback}
                          className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#32BEB9] text-[#062928] hover:bg-[#2DA097] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                        >
                          {playback.isPlaying ? (
                            <Pause className="w-5 h-5 fill-current" />
                          ) : (
                            <Play className="w-5 h-5 fill-current ml-0.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={handleNext}
                          disabled={!canControlPlayback}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-[#1E262B] hover:border-[#32BEB9] hover:text-[#16807B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                        >
                          <SkipForward className="w-4 h-4" />
                          <span>Next</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleToggleRepeat}
                          disabled={!canControlPlayback}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                            room.repeatTrack
                              ? 'border-[#32BEB9] bg-[#E8F8F7] text-[#0E5955]'
                              : 'border-slate-300 bg-white text-[#4B5563] hover:border-[#32BEB9] hover:text-[#16807B]'
                          }`}
                        >
                          <Repeat1 className="w-4 h-4" />
                          <span>{room.repeatTrack ? 'Repeat On' : 'Repeat'}</span>
                        </button>

                        {room.playbackMode === 'host' && !isHost && (
                          <span className="text-xs text-[#64748B]">Host controls playback</span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMuted((m) => !m)}
                          className="p-2 rounded-lg text-[#4B5563] hover:text-[#1E262B] hover:bg-slate-100 cursor-pointer"
                          aria-label={muted ? 'Unmute' : 'Mute'}
                        >
                          {muted || volume === 0 ? (
                            <VolumeX className="w-4 h-4" />
                          ) : (
                            <Volume2 className="w-4 h-4" />
                          )}
                        </button>
                        <input
                          type="range"
                          aria-label="Local volume"
                          min={0}
                          max={1}
                          step={0.02}
                          value={muted ? 0 : volume}
                          onChange={(e) => {
                            setMuted(false);
                            setVolume(Number(e.target.value));
                          }}
                          className="w-24 accent-[#32BEB9] cursor-pointer"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-10 text-center">
                  <Music2 className="w-9 h-9 text-[#16807B] mx-auto mb-3" />
                  <h2 className="font-display text-lg font-bold text-[#1E262B]">
                    No track playing right now
                  </h2>
                  <p className="mt-1 text-sm text-[#4B5563]">
                    Add a track from the Studio Library or paste an audio URL to start synced
                    playback.
                  </p>
                  <button
                    type="button"
                    onClick={() => setAddModalOpen(true)}
                    className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#32BEB9] px-4 py-2 text-sm font-bold text-[#062928] hover:bg-[#2DA097] cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Track</span>
                  </button>
                </div>
              )}

              {/* Quick Reaction Strip */}
              <div className="mt-5 pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
                <span className="text-xs font-semibold text-[#64748B]">Live reactions</span>
                <div className="flex items-center gap-1.5">
                  {REACTION_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleSendReaction(emoji)}
                      className="w-9 h-9 rounded-lg border border-slate-200 bg-[#F7FAFA] hover:border-[#32BEB9] hover:bg-[#E8F8F7] hover:scale-105 transition-transform flex items-center justify-center text-base cursor-pointer"
                      aria-label={`Send ${emoji} reaction`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Shared Queue */}
            <div className="rounded-xl border border-white/20 bg-white/95 backdrop-blur-md overflow-hidden shadow-xl">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-base font-bold text-[#1E262B]">
                    Up Next Queue ({queue.length})
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Upvote tracks to move them up, or reorder directly.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#32BEB9] bg-[#E8F8F7] px-3.5 py-2 text-xs font-bold text-[#0E5955] hover:bg-[#32BEB9] hover:text-[#062928] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Track</span>
                </button>
              </div>

              {queue.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="text-sm font-bold text-[#1E262B]">Queue is empty</p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Add songs so playback continues automatically when the current track ends.
                  </p>
                  <button
                    type="button"
                    onClick={() => setAddModalOpen(true)}
                    className="mt-4 rounded-lg bg-[#32BEB9] px-4 py-2 text-xs font-bold text-[#062928] hover:bg-[#2DA097] cursor-pointer"
                  >
                    Browse Studio Library
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {queue.map((track, idx) => {
                    const canRemove = isHost || track.addedById === user?.id;
                    return (
                      <div
                        key={track.id}
                        className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#F7FAFA] transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-5 text-xs font-mono text-[#64748B] tabular-nums shrink-0">
                            {idx + 1}
                          </span>
                          <ArtworkImage
                            src={track.coverUrl}
                            alt={track.title}
                            className="w-11 h-11 rounded-md object-cover shrink-0 border border-slate-200"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#1E262B] truncate">
                              {track.title}
                            </p>
                            <p className="text-xs text-[#64748B] truncate">
                              {track.artist} ·{' '}
                              <span className="font-mono tabular-nums">
                                {formatDuration(track.durationSec)}
                              </span>{' '}
                              · Added by {track.addedByName}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleVote(track.id, 1)}
                            className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                              track.myVote === 1
                                ? 'border-[#32BEB9] bg-[#E8F8F7] text-[#16807B]'
                                : 'border-slate-200 text-[#64748B] hover:text-[#1E262B]'
                            }`}
                            aria-label={`Upvote ${track.title}`}
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-6 text-center text-xs font-mono font-semibold tabular-nums text-[#1E262B]">
                            {track.score}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleVote(track.id, -1)}
                            className={`p-1.5 rounded-md border transition-colors cursor-pointer ${
                              track.myVote === -1
                                ? 'border-red-300 bg-red-50 text-[#C81E1E]'
                                : 'border-slate-200 text-[#64748B] hover:text-[#1E262B]'
                            }`}
                            aria-label={`Downvote ${track.title}`}
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleReorder(track.id, 'up')}
                            className="p-1.5 rounded-md border border-slate-200 text-[#64748B] hover:text-[#1E262B] disabled:opacity-30 cursor-pointer"
                            aria-label={`Move ${track.title} up`}
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === queue.length - 1}
                            onClick={() => void handleReorder(track.id, 'down')}
                            className="p-1.5 rounded-md border border-slate-200 text-[#64748B] hover:text-[#1E262B] disabled:opacity-30 cursor-pointer"
                            aria-label={`Move ${track.title} down`}
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>

                          {canRemove && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveTrack(track.id)}
                              className="p-1.5 rounded-md border border-slate-200 text-[#64748B] hover:text-[#C81E1E] hover:border-red-300 cursor-pointer"
                              aria-label={`Remove ${track.title}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Panel: Chat & Online Members */}
          <div className="lg:col-span-4 rounded-xl border border-white/20 bg-white/95 backdrop-blur-md flex flex-col h-[540px] lg:h-[680px] shadow-xl">
            <div className="p-2 border-b border-slate-200 grid grid-cols-2 gap-1 bg-[#F4F7F8] rounded-t-xl">
              <button
                type="button"
                onClick={() => setSideTab('chat')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-colors cursor-pointer ${
                  sideTab === 'chat'
                    ? 'bg-[#32BEB9] text-[#062928]'
                    : 'text-[#4B5563] hover:text-[#1E262B]'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Chat ({messages.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setSideTab('members')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition-colors cursor-pointer ${
                  sideTab === 'members'
                    ? 'bg-[#32BEB9] text-[#062928]'
                    : 'text-[#4B5563] hover:text-[#1E262B]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Members ({members.length})</span>
              </button>
            </div>

            {sideTab === 'chat' ? (
              <>
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {messages.length === 0 ? (
                    <p className="text-xs text-[#64748B] text-center py-8">
                      No messages yet. Say hello to the room.
                    </p>
                  ) : (
                    messages.map((msg) =>
                      msg.kind === 'system' ? (
                        <div key={msg.id} className="py-1 text-center text-xs text-[#64748B]">
                          {msg.content} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatClockTime(msg.createdAt)}
                          </span>
                        </div>
                      ) : (
                        <div key={msg.id} className="flex items-start gap-2.5">
                          <div
                            className="w-7 h-7 rounded-md flex items-center justify-center text-[11px] font-bold text-white shrink-0 mt-0.5"
                            style={{ backgroundColor: msg.avatarColor }}
                          >
                            {getInitials(msg.displayName)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2">
                              <span className="text-xs font-bold text-[#1E262B] truncate">
                                {msg.displayName}
                              </span>
                              <span className="text-[11px] font-mono text-[#64748B] tabular-nums shrink-0">
                                {formatClockTime(msg.createdAt)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-sm text-[#374151] break-words leading-snug">
                              {msg.content}
                            </p>
                          </div>
                        </div>
                      )
                    )
                  )}
                  <div ref={chatEndRef} />
                </div>

                <form onSubmit={handleSendChat} className="p-3 border-t border-slate-200">
                  {room.chatMuted && !isHost ? (
                    <p className="text-xs font-semibold text-[#B3428B] text-center py-2">
                      Chat is muted by the room host.
                    </p>
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        maxLength={400}
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        placeholder="Send a message..."
                        className="flex-1 rounded-lg border border-slate-300 bg-[#F7FAFA] px-3 py-2 text-sm text-[#1E262B] placeholder:text-slate-400 focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={!chatInput.trim()}
                        className="rounded-lg bg-[#32BEB9] p-2 text-[#062928] hover:bg-[#2DA097] disabled:opacity-40 transition-colors cursor-pointer"
                        aria-label="Send message"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </form>
              </>
            ) : (
              <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
                {members.map((m) => {
                  const isSelf = m.userId === user?.id;
                  return (
                    <div key={m.userId} className="px-4 py-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold text-white shrink-0"
                          style={{ backgroundColor: m.avatarColor }}
                        >
                          {getInitials(m.displayName)}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-[#1E262B] truncate">
                              {m.displayName}
                            </span>
                            {isSelf && <span className="text-xs text-[#64748B]">(You)</span>}
                          </div>
                          <p className="text-xs text-[#64748B] truncate">
                            {m.isHost ? 'Host' : m.isGuest ? 'Guest Listener' : 'Member'}
                            {m.tabCount > 1 ? ` · ${m.tabCount} tabs` : ''}
                          </p>
                        </div>
                      </div>

                      {isHost && !m.isHost && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleTransferHost(m.userId)}
                            title="Make Host"
                            className="p-1.5 rounded-md border border-slate-200 text-[#64748B] hover:text-[#16807B] hover:border-[#32BEB9] cursor-pointer"
                            aria-label={`Make ${m.displayName} host`}
                          >
                            <Crown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleKick(m.userId)}
                            title="Remove from room"
                            className="p-1.5 rounded-md border border-slate-200 text-[#64748B] hover:text-[#C81E1E] hover:border-red-300 cursor-pointer"
                            aria-label={`Remove ${m.displayName}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Add Track Modal */}
        {addModalOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Add track to queue"
          >
            <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xl">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="font-display text-lg font-bold text-[#1E262B]">
                  Add Track to Queue
                </h2>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="p-1 text-slate-400 hover:text-[#1E262B] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5">
                <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#F4F7F8] p-1 border border-slate-200 mb-5">
                  <button
                    type="button"
                    onClick={() => setAddTab('search')}
                    className={`rounded-md py-2 text-xs font-bold cursor-pointer ${
                      addTab === 'search'
                        ? 'bg-[#32BEB9] text-[#062928]'
                        : 'text-[#4B5563] hover:text-[#1E262B]'
                    }`}
                  >
                    Search Songs
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddTab('library')}
                    className={`rounded-md py-2 text-xs font-bold cursor-pointer ${
                      addTab === 'library'
                        ? 'bg-[#32BEB9] text-[#062928]'
                        : 'text-[#4B5563] hover:text-[#1E262B]'
                    }`}
                  >
                    Studio Library
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddTab('custom')}
                    className={`rounded-md py-2 text-xs font-bold cursor-pointer ${
                      addTab === 'custom'
                        ? 'bg-[#32BEB9] text-[#062928]'
                        : 'text-[#4B5563] hover:text-[#1E262B]'
                    }`}
                  >
                    Custom URL
                  </button>
                </div>

                {addTab === 'search' ? (
                  <div className="space-y-3">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void runModalMusicSearch(searchQuery, searchLang);
                      }}
                      className="flex gap-2"
                    >
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search movie or song (e.g. Hi Nanna, Samayama)..."
                          className="w-full rounded-lg border border-slate-300 bg-[#F7FAFA] pl-9 pr-3 py-2 text-sm text-[#1E262B] focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={searchingMusic}
                        className="rounded-lg bg-[#32BEB9] px-4 py-2 text-xs font-bold text-[#062928] hover:bg-[#2DA097] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {searchingMusic ? 'Searching...' : 'Search'}
                      </button>
                    </form>

                    <div className="flex flex-wrap gap-1.5">
                      {MUSIC_LANGUAGES.map((lang) => (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => {
                            setSearchLang(lang);
                            void runModalMusicSearch(searchQuery, lang);
                          }}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                            searchLang === lang
                              ? 'bg-[#062928] text-[#5EEAD4]'
                              : 'bg-[#F4F7F8] text-[#4B5563] hover:bg-[#E8F8F7]'
                          }`}
                        >
                          {lang}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {searchingMusic ? (
                        <div className="py-10 text-center text-xs text-[#64748B]">
                          Searching songs...
                        </div>
                      ) : searchResults.length === 0 ? (
                        <div className="py-10 text-center text-xs text-[#64748B]">
                          Search a movie or song above (like Hi Nanna or Arijit Singh).
                        </div>
                      ) : (
                        searchResults.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-[#F7FAFA] p-2.5"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <ArtworkImage
                                src={item.coverUrl}
                                alt={item.title}
                                className="w-11 h-11 rounded object-cover shrink-0 border border-slate-200"
                              />
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-[#1E262B] truncate">
                                  {item.title}
                                </p>
                                <p className="text-xs text-[#64748B] truncate">
                                  {item.artist} · {item.language} ·{' '}
                                  <span className="font-mono tabular-nums">
                                    {formatDuration(item.durationSec)}
                                  </span>
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={addingTrack}
                              onClick={() => void handleAddSearchedTrack(item)}
                              className="rounded-lg bg-[#32BEB9] px-3 py-1.5 text-xs font-bold text-[#062928] hover:bg-[#2DA097] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              Queue
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ) : addTab === 'library' ? (
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                    {STUDIO_LIBRARY.map((item) => (
                      <div
                        key={item.slug}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-[#F7FAFA] p-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <ArtworkImage
                            src={item.coverUrl}
                            alt={item.title}
                            className="w-11 h-11 rounded object-cover shrink-0 border border-slate-200"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#1E262B] truncate">
                              {item.title}
                            </p>
                            <p className="text-xs text-[#64748B] truncate">
                              {item.artist} · {item.genre} ·{' '}
                              <span className="font-mono tabular-nums">
                                {formatDuration(item.durationSec)}
                              </span>
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={addingTrack}
                          onClick={() => void handleAddStudioTrack(item.slug)}
                          className="rounded-lg bg-[#32BEB9] px-3 py-1.5 text-xs font-bold text-[#062928] hover:bg-[#2DA097] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Queue
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <form onSubmit={handleAddCustomTrack} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#1E262B] mb-1">
                          Title
                        </label>
                        <input
                          type="text"
                          value={customTitle}
                          onChange={(e) => setCustomTitle(e.target.value)}
                          placeholder="Sunset Echoes"
                          className="w-full rounded-lg border border-slate-300 bg-[#F7FAFA] px-3 py-2 text-sm text-[#1E262B] focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[#1E262B] mb-1">
                          Artist
                        </label>
                        <input
                          type="text"
                          value={customArtist}
                          onChange={(e) => setCustomArtist(e.target.value)}
                          placeholder="Artist Name"
                          className="w-full rounded-lg border border-slate-300 bg-[#F7FAFA] px-3 py-2 text-sm text-[#1E262B] focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#1E262B] mb-1">
                        Direct Audio URL (MP3, WAV, or OGG)
                      </label>
                      <input
                        type="url"
                        value={customUrl}
                        onChange={(e) => setCustomUrl(e.target.value)}
                        placeholder="https://example.com/audio.mp3"
                        className="w-full rounded-lg border border-slate-300 bg-[#F7FAFA] px-3 py-2 text-sm text-[#1E262B] focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#1E262B] mb-1">
                        Duration (seconds)
                      </label>
                      <input
                        type="number"
                        min={10}
                        max={3600}
                        value={customDuration}
                        onChange={(e) => setCustomDuration(e.target.value)}
                        className="w-32 rounded-lg border border-slate-300 bg-[#F7FAFA] px-3 py-2 text-sm font-mono text-[#1E262B] focus:border-[#32BEB9] focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-between pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setCustomTitle('Broken Stream Test');
                          setCustomArtist('Fallback Check');
                          setCustomUrl('https://invalid.tuneroom.local/missing.mp3');
                          setCustomDuration('60');
                        }}
                        className="text-xs font-semibold text-[#16807B] hover:text-[#B3428B] underline cursor-pointer"
                      >
                        Fill invalid URL test
                      </button>
                      <button
                        type="submit"
                        disabled={addingTrack}
                        className="rounded-lg bg-[#32BEB9] px-4 py-2 text-sm font-bold text-[#062928] hover:bg-[#2DA097] disabled:opacity-50 cursor-pointer"
                      >
                        {addingTrack ? 'Adding...' : 'Add to Queue'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
