export type YouTubePlaybackCommandType =
  | 'play'
  | 'pause'
  | 'stop'
  | 'mute'
  | 'unmute'
  | 'set_volume'
  | 'seek_by'
  | 'seek_to';

export interface YouTubePlaybackCommand {
  type: YouTubePlaybackCommandType;
  value?: number;
  issuedAt: number;
}

export interface YouTubeViewportData {
  source: string;
  title?: string;
  videoId?: string;
  playlistId?: string;
  channelId?: string;
  startSeconds?: number;
  autoplay?: boolean;
  command?: YouTubePlaybackCommand;
}

export interface ParsedYouTubeSource {
  videoId?: string;
  playlistId?: string;
  channelId?: string;
  channelHandle?: string;
  channelPath?: string;
  startSeconds?: number;
  canonicalUrl: string;
}

const YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_LIST_ID_PATTERN = /^[a-zA-Z0-9_-]{12,}$/;
// Bare tokens are only treated as playlist ids when they carry a known
// playlist prefix; otherwise a long single-word search query (for example
// "lofihiphopradio") would be misread as a playlist id and skip the resolver.
const YOUTUBE_BARE_LIST_ID_PATTERN = /^(?:PL|UU|LL|FL|RD|OL)[a-zA-Z0-9_-]{10,}$/;
const YOUTUBE_CHANNEL_ID_PATTERN = /^UC[a-zA-Z0-9_-]{22}$/;
const YOUTUBE_HANDLE_PATTERN = /^@[\w.-]{2,}$/;

const parseYouTubeTimestamp = (value: string | null): number | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim().toLowerCase();
  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) return Math.floor(numericSeconds);

  const match = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!match) return undefined;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : undefined;
};

const firstPathSegment = (url: URL, index: number) => (
  url.pathname.split('/').filter(Boolean)[index] || ''
);

const normalizeHostname = (hostname: string) => (
  hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '').replace(/^music\./, '')
);

export const parseYouTubeSource = (input: string): ParsedYouTubeSource | null => {
  const source = input.trim();
  if (!source) return null;

  if (YOUTUBE_VIDEO_ID_PATTERN.test(source)) {
    return {
      videoId: source,
      canonicalUrl: `https://www.youtube.com/watch?v=${source}`,
    };
  }

  if (YOUTUBE_CHANNEL_ID_PATTERN.test(source)) {
    return {
      channelId: source,
      canonicalUrl: `https://www.youtube.com/channel/${source}`,
    };
  }

  if (YOUTUBE_HANDLE_PATTERN.test(source)) {
    return {
      channelHandle: source,
      canonicalUrl: `https://www.youtube.com/${source}`,
    };
  }

  if (YOUTUBE_BARE_LIST_ID_PATTERN.test(source)) {
    return {
      playlistId: source,
      canonicalUrl: `https://www.youtube.com/playlist?list=${source}`,
    };
  }

  let url: URL;
  try {
    url = new URL(source);
  } catch {
    try {
      url = new URL(`https://${source}`);
    } catch {
      return null;
    }
  }

  const hostname = normalizeHostname(url.hostname);
  const startSeconds = parseYouTubeTimestamp(url.searchParams.get('t') || url.searchParams.get('start'));
  let videoId = '';
  let playlistId = url.searchParams.get('list') || '';
  let channelId = '';
  let channelHandle = '';
  let channelPath = '';

  if (hostname === 'youtu.be') {
    videoId = firstPathSegment(url, 0);
  } else if (hostname === 'youtube.com' || hostname === 'youtube-nocookie.com') {
    const first = firstPathSegment(url, 0);
    const second = firstPathSegment(url, 1);

    if (first === 'watch') {
      videoId = url.searchParams.get('v') || '';
    } else if (first === 'embed' && second === 'live_stream') {
      channelId = url.searchParams.get('channel') || '';
    } else if (['embed', 'shorts', 'live'].includes(first)) {
      videoId = second;
    } else if (first === 'playlist') {
      videoId = '';
    } else if (first === 'channel' && YOUTUBE_CHANNEL_ID_PATTERN.test(second)) {
      channelId = second;
    } else if (first.startsWith('@') && YOUTUBE_HANDLE_PATTERN.test(first)) {
      channelHandle = first;
    } else if (['c', 'user'].includes(first) && second) {
      channelPath = `/${first}/${second}`;
    }
  } else {
    return null;
  }

  if (videoId && !YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) videoId = '';
  if (playlistId && !YOUTUBE_LIST_ID_PATTERN.test(playlistId)) playlistId = '';
  if (channelId && !YOUTUBE_CHANNEL_ID_PATTERN.test(channelId)) channelId = '';
  if (channelHandle && !YOUTUBE_HANDLE_PATTERN.test(channelHandle)) channelHandle = '';

  if (!videoId && !playlistId && !channelId && !channelHandle && !channelPath) return null;

  const canonical = new URL('https://www.youtube.com/watch');
  if (videoId) canonical.searchParams.set('v', videoId);
  if (playlistId) canonical.searchParams.set('list', playlistId);
  if (channelId) return { channelId, startSeconds, canonicalUrl: `https://www.youtube.com/channel/${channelId}` };
  if (channelHandle) return { channelHandle, startSeconds, canonicalUrl: `https://www.youtube.com/${channelHandle}` };
  if (channelPath) return { channelPath, startSeconds, canonicalUrl: `https://www.youtube.com${channelPath}` };
  if (!videoId && playlistId) return { playlistId, startSeconds, canonicalUrl: `https://www.youtube.com/playlist?list=${playlistId}` };

  return {
    videoId,
    playlistId: playlistId || undefined,
    startSeconds,
    canonicalUrl: canonical.toString(),
  };
};

export const createYouTubeViewportData = (
  source: string,
  options: { title?: string; autoplay?: boolean } = {},
): YouTubeViewportData | null => {
  const parsed = parseYouTubeSource(source);
  if (!parsed) return null;
  if (!parsed.videoId && !parsed.playlistId && !parsed.channelId) return null;
  return {
    source: parsed.canonicalUrl,
    title: options.title,
    videoId: parsed.videoId,
    playlistId: parsed.playlistId,
    channelId: parsed.channelId,
    startSeconds: parsed.startSeconds,
    autoplay: options.autoplay,
  };
};

export const createYouTubeCommand = (
  type: YouTubePlaybackCommandType,
  value?: number,
): YouTubePlaybackCommand => ({
  type,
  value,
  issuedAt: Date.now(),
});
