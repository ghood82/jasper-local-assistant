import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { YouTubePlaybackCommand, YouTubeViewportData } from '../utils/youtube';

type YouTubePlayerVars = Record<string, string | number>;

interface YouTubePlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  mute: () => void;
  unMute: () => void;
  setVolume: (volume: number) => void;
  getCurrentTime: () => number;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  destroy: () => void;
}

interface YouTubeApi {
  Player: new (
    element: HTMLElement,
    options: {
      videoId?: string;
      playerVars?: YouTubePlayerVars;
      events?: {
        onReady?: (event: { target: YouTubePlayer }) => void;
        onStateChange?: (event: { data: number; target: YouTubePlayer }) => void;
        onError?: (event: { data: number }) => void;
      };
    },
  ) => YouTubePlayer;
}

declare global {
  interface Window {
    YT?: YouTubeApi;
    onYouTubeIframeAPIReady?: () => void;
    __jasperYouTubeIframeApiReady?: Promise<YouTubeApi>;
  }
}

interface YouTubeViewportProps {
  youtube: YouTubeViewportData;
  /** Keep the player mounted but pause hidden media; reopening never forces play. */
  playbackPaused?: boolean;
}

const clampVolume = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

const loadYouTubeIframeApi = () => {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (window.__jasperYouTubeIframeApiReady) return window.__jasperYouTubeIframeApiReady;

  window.__jasperYouTubeIframeApiReady = new Promise<YouTubeApi>((resolve, reject) => {
    const existingCallback = window.onYouTubeIframeAPIReady;
    const timeout = window.setTimeout(() => {
      window.__jasperYouTubeIframeApiReady = undefined;
      reject(new Error('YouTube IFrame API timed out.'));
    }, 10000);

    window.onYouTubeIframeAPIReady = () => {
      existingCallback?.();
      window.clearTimeout(timeout);
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        reject(new Error('YouTube IFrame API loaded without a player constructor.'));
      }
    };

    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timeout);
        window.__jasperYouTubeIframeApiReady = undefined;
        reject(new Error('Unable to load the YouTube IFrame API.'));
      };
      document.head.appendChild(script);
    }
  });

  return window.__jasperYouTubeIframeApiReady;
};

const buildPlayerVars = (youtube: YouTubeViewportData): YouTubePlayerVars => {
  const vars: YouTubePlayerVars = {
    autoplay: youtube.autoplay === false ? 0 : 1,
    controls: 1,
    modestbranding: 1,
    rel: 0,
    playsinline: 1,
    enablejsapi: 1,
    origin: window.location.origin,
  };

  if (youtube.startSeconds !== undefined) vars.start = youtube.startSeconds;
  if (youtube.playlistId) {
    vars.listType = 'playlist';
    vars.list = youtube.playlistId;
  }

  return vars;
};

const applyCommand = (player: YouTubePlayer, command: YouTubePlaybackCommand) => {
  switch (command.type) {
    case 'play':
      player.playVideo();
      break;
    case 'pause':
      player.pauseVideo();
      break;
    case 'stop':
      player.stopVideo();
      break;
    case 'mute':
      player.mute();
      break;
    case 'unmute':
      player.unMute();
      break;
    case 'set_volume':
      player.setVolume(clampVolume(command.value ?? 50));
      break;
    case 'seek_by':
      player.seekTo(Math.max(0, player.getCurrentTime() + (command.value ?? 0)), true);
      break;
    case 'seek_to':
      player.seekTo(Math.max(0, command.value ?? 0), true);
      break;
  }
};

const postIframeCommand = (iframe: HTMLIFrameElement, command: YouTubePlaybackCommand) => {
  const funcByType: Record<YouTubePlaybackCommand['type'], string> = {
    play: 'playVideo',
    pause: 'pauseVideo',
    stop: 'stopVideo',
    mute: 'mute',
    unmute: 'unMute',
    set_volume: 'setVolume',
    seek_by: 'seekTo',
    seek_to: 'seekTo',
  };
  const func = funcByType[command.type];
  const args = command.type === 'set_volume'
    ? [clampVolume(command.value ?? 50)]
    : command.type === 'seek_to'
      ? [Math.max(0, command.value ?? 0), true]
      : [];
  if (!func || (command.type === 'seek_by')) return false;
  iframe.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube.com');
  return true;
};

const errorLabel = (code: number) => {
  switch (code) {
    case 2:
      return 'Invalid video id';
    case 5:
      return 'HTML5 playback error';
    case 100:
      return 'Video unavailable';
    case 101:
    case 150:
      return 'Embedding disabled by owner';
    default:
      return `YouTube error ${code}`;
  }
};

export const YouTubeViewport: React.FC<YouTubeViewportProps> = ({ youtube, playbackPaused = false }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const playbackPausedRef = useRef(playbackPaused);
  const pendingCommandRef = useRef<YouTubePlaybackCommand | null>(null);
  const lastCommandAtRef = useRef<number | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'error'>('loading');
  const [error, setError] = useState('');
  const title = youtube.title || (youtube.playlistId ? 'YouTube Playlist' : youtube.channelId ? 'YouTube Live' : 'YouTube Video');
  const fallbackLiveUrl = useMemo(() => (
    youtube.channelId
      ? `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(youtube.channelId)}&autoplay=1&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`
      : ''
  ), [youtube.channelId]);

  useLayoutEffect(() => {
    playbackPausedRef.current = playbackPaused;
    if (!playbackPaused) return;
    const pause: YouTubePlaybackCommand = { type: 'pause', issuedAt: Date.now() };
    if (!playerRef.current && !iframeRef.current) pendingCommandRef.current = pause;
    const pausePlayback = () => {
      try { playerRef.current?.pauseVideo?.(); } catch { /* Retry once the API is ready. */ }
      if (iframeRef.current) postIframeCommand(iframeRef.current, pause);
    };
    pausePlayback();
    // Raw channel embeds may not yet accept commands at load. Repeat only while
    // hidden so late initialization cannot leave autoplay running unnoticed.
    const timer = window.setInterval(pausePlayback, 500);
    return () => window.clearInterval(timer);
  }, [playbackPaused]);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    setError('');

    if (youtube.channelId && !youtube.videoId && !youtube.playlistId) {
      setStatus('ready');
      return () => undefined;
    }

    const target = containerRef.current;
    if (!target) return () => undefined;

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !containerRef.current) return;
        playerRef.current?.destroy();
        // The iframe API replaces the element it is given (and destroy()
        // removes it), so build each player on a disposable child instead of
        // the React-managed div — otherwise the second video mounts into a
        // detached node and the viewport stays black.
        const host = document.createElement('div');
        host.className = 'h-full w-full';
        containerRef.current.replaceChildren(host);
        playerRef.current = new YT.Player(host, {
          videoId: youtube.videoId,
          playerVars: { ...buildPlayerVars(youtube), ...(playbackPausedRef.current ? { autoplay: 0 } : {}) },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              setStatus('ready');
              const command = pendingCommandRef.current;
              if (command) {
                applyCommand(event.target, command);
                pendingCommandRef.current = null;
              } else if (youtube.autoplay !== false && !playbackPausedRef.current) {
                event.target.playVideo();
              }
              if (playbackPausedRef.current) event.target.pauseVideo();
            },
            onStateChange: (event) => {
              if (cancelled) return;
              if (event.data === 1 && playbackPausedRef.current) { event.target.pauseVideo(); return; }
              if (event.data === 1) setStatus('playing');
              if (event.data === 2) setStatus('paused');
              if (event.data === 0) setStatus('ended');
            },
            onError: (event) => {
              if (cancelled) return;
              setStatus('error');
              setError(errorLabel(event.data));
            },
          },
        });
      })
      .catch((loadError) => {
        if (cancelled) return;
        setStatus('error');
        setError(loadError instanceof Error ? loadError.message : 'Unable to load YouTube.');
      });

    return () => {
      cancelled = true;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
  }, [youtube.videoId, youtube.playlistId, youtube.channelId, youtube.startSeconds, youtube.autoplay]);

  useEffect(() => {
    const requestedCommand = youtube.command;
    const command = requestedCommand?.type === 'play' && playbackPausedRef.current
      ? { ...requestedCommand, type: 'pause' as const } : requestedCommand;
    if (!command || lastCommandAtRef.current === command.issuedAt) return;
    lastCommandAtRef.current = command.issuedAt;
    const player = playerRef.current;
    if (!player) {
      if (iframeRef.current && postIframeCommand(iframeRef.current, command)) {
        if (command.type === 'play') setStatus('playing');
        if (command.type === 'pause') setStatus('paused');
        if (command.type === 'stop') setStatus('ended');
        return;
      }
      pendingCommandRef.current = command;
      return;
    }
    applyCommand(player, command);
  }, [youtube.command]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      {youtube.channelId && !youtube.videoId && !youtube.playlistId ? (
        <iframe
          ref={iframeRef}
          src={fallbackLiveUrl}
          onLoad={() => {
            if (playbackPausedRef.current && iframeRef.current) postIframeCommand(iframeRef.current, { type: 'pause', issuedAt: Date.now() });
          }}
          title={title}
          className="h-full w-full border-0"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <div ref={containerRef} className="h-full w-full" />
      )}

      <div className="pointer-events-none absolute left-3 top-3 z-20 border border-red-400/25 bg-black/70 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.24em] text-red-100/85 backdrop-blur">
        {title}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 z-20 border border-cyan-400/20 bg-black/65 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.22em] text-cyan-100/75 backdrop-blur">
        YouTube // {status}
      </div>
      {status === 'error' && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/75">
          <div className="border border-red-500/40 bg-red-950/20 px-5 py-4 text-center font-mono text-xs uppercase tracking-[0.22em] text-red-100">
            {error || 'YouTube unavailable'}
          </div>
        </div>
      )}
      <div className="pointer-events-none absolute inset-0 border border-cyan-500/20 shadow-[inset_0_0_35px_rgba(34,211,238,0.08)]" />
    </div>
  );
};
