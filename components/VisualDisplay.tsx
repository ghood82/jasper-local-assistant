
import React, { Suspense, useState, useEffect } from 'react';
import { HudManifest, HudSegmentKey, VisionFrameMeta, VisualData } from '../types';
import { LiveMediaDeck } from './LiveMediaDeck';
import { CameraInspectionViewport } from './CameraInspectionViewport';
import { YouTubeViewport } from './YouTubeViewport';

const StreetMapViewport = React.lazy(() =>
  import('./StreetMapViewport').then(module => ({ default: module.StreetMapViewport }))
);

export type VisualDisplayAppearance = 'classic' | 'glass';

interface VisualDisplayProps {
  data: VisualData;
  theme: 'default' | 'critical' | 'minimal';
  /**
   * classic: self-contained white dashboard panel with its own header and close chrome.
   * glass: chromeless dark translucent content for the floating Glass hub, which
   * supplies its own header, drag handle, and close controls.
   */
  appearance?: VisualDisplayAppearance;
  playbackPaused?: boolean;
  isProcessing?: boolean;
  reserveHeaderActionSpace?: boolean;
  activeHudSegment?: HudSegmentKey;
  hudManifest?: HudManifest | null;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  cameraStream?: MediaStream | null;
  isVisionActive?: boolean;
  lastVisionFrame?: VisionFrameMeta | null;
  onClose?: () => void;
}

export const VisualDisplay: React.FC<VisualDisplayProps> = ({
  data,
  theme,
  appearance = 'classic',
  playbackPaused = false,
  isProcessing,
  reserveHeaderActionSpace = false,
  activeHudSegment = 'map',
  hudManifest = null,
  videoRef,
  cameraStream = null,
  isVisionActive = false,
  lastVisionFrame = null,
  onClose,
}) => {
  const [imgError, setImgError] = useState(false);
  const isGlass = appearance === 'glass';
  const showProcessingOverlay = isProcessing && data.type !== 'map' && data.type !== 'camera_inspection' && data.type !== 'youtube';
  const showHudMediaDeck = activeHudSegment !== 'map';
  // Glass mode is chromeless: the floating hub renders the header and close
  // controls, so the internal viewport chrome collapses to zero height.
  const contentTop = isGlass ? 'top-0' : 'top-12';

  useEffect(() => {
    setImgError(false);
  }, [data]);

  const getBorderColor = () => {
    switch (theme) {
      case 'critical': return 'border-rose-200';
      case 'minimal': return 'border-slate-200';
      default: return 'border-slate-200';
    }
  };

  const getTextColor = () => {
    if (isGlass) return theme === 'critical' ? 'text-rose-300' : 'text-[#2DD4A8]';
    switch (theme) {
      case 'critical': return 'text-rose-700';
      case 'minimal': return 'text-slate-700';
      default: return 'text-blue-700';
    }
  };

  const surface = isGlass
    ? {
        root: 'relative flex h-full w-full flex-col overflow-hidden bg-transparent',
        mediaBackdrop: 'bg-[#0E0F13]',
        contentArea: 'relative z-0 flex flex-1 flex-col p-6',
        heading: 'text-white/85',
        body: 'text-white/60',
        label: 'text-white/40',
        card: 'rounded-[8px] border border-white/[0.08] bg-white/[0.04]',
        cardHover: 'hover:border-[#2DD4A8]/40',
        divider: 'border-white/[0.08]',
        chip: 'rounded-[8px] border border-white/[0.1] bg-[#16171D]/85 text-white/70 backdrop-blur-xl',
        errorChip: 'rounded-[8px] border border-rose-300/30 bg-rose-950/40 p-4 text-sm font-semibold text-rose-200',
      }
    : {
        root: `jasper-overview-panel relative flex h-full w-full flex-col overflow-hidden rounded-lg border bg-white shadow-sm ${getBorderColor()}`,
        mediaBackdrop: 'bg-slate-950',
        contentArea: 'relative z-0 flex flex-1 flex-col bg-slate-50 p-6 pt-16',
        heading: 'text-slate-950',
        body: 'text-slate-600',
        label: 'text-slate-500',
        card: 'rounded-md border border-slate-200 bg-white shadow-sm',
        cardHover: 'hover:border-blue-200',
        divider: 'border-slate-200',
        chip: 'rounded-md border border-slate-200 bg-white/90 text-slate-600 shadow-sm backdrop-blur',
        errorChip: 'rounded-md border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-700',
      };

  const downloadImage = (url: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = `jasper_gen_${Date.now()}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const ProcessingOverlay = () => (
      <div className={`absolute inset-0 z-50 flex items-center justify-center ${isGlass ? 'bg-[#0E0F13]/65 backdrop-blur-[2px]' : 'bg-white/75 backdrop-blur-[2px]'}`}>
           <div className="flex flex-col items-center gap-4">
               <div className={`h-12 w-12 animate-spin rounded-full border-4 border-t-transparent ${theme === 'critical' ? (isGlass ? 'border-rose-400' : 'border-rose-500') : (isGlass ? 'border-[#2DD4A8]' : 'border-blue-500')}`}></div>
               <span className={`text-xs font-semibold uppercase tracking-[0.16em] animate-pulse ${getTextColor()}`}>Executing request...</span>
           </div>
      </div>
  );

  return (
    <div className={surface.root}>
        {!isGlass && onClose && (data.type !== 'none' || showHudMediaDeck) && (
            <button
                type="button"
                onClick={onClose}
                aria-label="Close display"
                title="Close display"
                className="absolute right-4 top-4 z-[70] flex h-8 items-center gap-2 rounded-md border border-slate-200 bg-white/95 px-3 text-xs font-semibold uppercase tracking-[0.08em] text-slate-600 shadow-sm backdrop-blur transition hover:border-blue-200 hover:text-blue-700"
            >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M6 6l12 12M18 6 6 18" />
                </svg>
                Close
            </button>
        )}
        {/* Viewport Header */}
{!isGlass && (
        <div className={`absolute left-0 right-0 top-0 z-20 flex h-12 items-center justify-between border-b border-slate-200 bg-white/92 py-0 pl-5 backdrop-blur ${reserveHeaderActionSpace ? 'pr-16' : 'pr-5'}`}>
            <div className="text-sm font-semibold text-slate-950">Display</div>
            <div className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">{showHudMediaDeck ? 'HUD media' : data.type === 'none' ? 'Idle' : 'Active'}</div>
        </div>
)}

        {/* Decorative HUD Elements */}
        {!isGlass && <div className="absolute left-0 right-0 top-12 z-10 h-px bg-slate-100"></div>}

        {showProcessingOverlay && <ProcessingOverlay />}

        {data.type === 'camera_inspection' ? (
            <div className={`absolute inset-0 ${contentTop} bg-slate-950`}>
                <CameraInspectionViewport
                    videoRef={videoRef}
                    stream={cameraStream}
                    isActive={isVisionActive}
                    lastFrame={lastVisionFrame}
                />
            </div>
        ) : showHudMediaDeck ? (
            <div className={`absolute inset-0 ${contentTop} bg-slate-950`}>
                <LiveMediaDeck currentSegment={activeHudSegment} manifest={hudManifest} />
            </div>
        ) : data.type === 'youtube' && data.youtube ? (
            <div className={`absolute inset-0 ${contentTop} bg-slate-950`}>
                <YouTubeViewport youtube={data.youtube} playbackPaused={playbackPaused} />
            </div>
        ) : data.type === 'memory_graph' && data.memoryGraph ? (
            <div className={`absolute inset-0 ${contentTop} ${isGlass ? 'bg-[#0E0F13]' : 'bg-white'}`}>
                <iframe
                    src={data.memoryGraph.url}
                    title={data.memoryGraph.title}
                    className="h-full w-full border-0"
                    allow="fullscreen"
                />
            </div>
        ) : data.type === 'map' && data.map ? (
            <div className={`absolute inset-0 ${contentTop} bg-slate-950`}>
                <Suspense fallback={
                    <div className={`absolute inset-0 flex items-center justify-center ${isGlass ? 'bg-[#0E0F13]' : 'bg-slate-50'}`}>
                        <div className={`animate-pulse text-sm font-semibold ${isGlass ? 'text-white/45' : 'text-slate-500'}`}>Loading map...</div>
                    </div>
                }>
                    <StreetMapViewport map={data.map} />
                </Suspense>
            </div>
        ) : data.type === 'image' && data.image ? (
            <div className={`group absolute inset-0 ${contentTop} z-0 flex items-center justify-center p-4 ${isGlass ? '' : 'bg-slate-50'}`}>
                {!imgError ? (
                    <>
                    <img
                        src={data.image.url}
                        alt={data.image.prompt}
                        className={`max-h-full max-w-full object-contain ${isGlass ? 'rounded-[8px] border border-white/[0.08] shadow-[0_18px_50px_rgba(0,0,0,0.35)]' : 'rounded-md border border-slate-200 shadow-sm'}`}
                        onError={() => setImgError(true)}
                    />
                    <button
                        onClick={() => downloadImage(data.image!.url)}
                        className={`absolute right-4 top-4 z-10 p-2 opacity-0 transition-opacity group-hover:opacity-100 ${isGlass ? 'rounded-[8px] border border-white/[0.1] bg-[#16171D]/85 text-white/70 backdrop-blur-xl hover:text-[#2DD4A8]' : 'rounded-md border border-slate-200 bg-white/90 text-slate-600 shadow-sm backdrop-blur hover:text-blue-700'}`}
                        title="Save as JPEG"
                    >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                    </button>
                    </>
                ) : (
                        <div className={surface.errorChip}>Asset could not load</div>
                )}

                {/* Image Prompt Overlay */}
                <div className="absolute bottom-4 left-0 right-0 flex justify-center pointer-events-none">
                    <span className={`max-w-[80%] truncate px-3 py-1 text-xs ${surface.chip}`}>
                        {data.image.prompt}
                    </span>
                </div>
            </div>
        ) : (
            /* Standard Text/Data Content Area */
            <div className={surface.contentArea}>

                {data.type === 'searching' && (
                        <div className="flex-1 flex items-center justify-center">
                        <div className="text-center">
                            <div className={`animate-pulse text-4xl font-semibold ${isGlass ? 'text-[#2DD4A8]/55' : 'text-blue-200'}`}>Searching</div>
                            <div className={`mt-2 text-sm ${surface.label}`}>Querying global network</div>
                        </div>
                        </div>
                )}

                {data.type === 'weather' && data.weather && (
                    <div className="flex-1 flex flex-col items-center justify-center">
                            <div className={`text-8xl font-bold ${getTextColor()}`}>
                            {data.weather.temperature}
                            </div>
                            <div className={`mt-2 text-xl font-semibold ${isGlass ? 'text-white/85' : 'text-slate-700'}`}>{data.weather.condition}</div>
                            {data.weather.updatedAt && (
                                <div className={`mt-3 text-xs ${surface.label}`}>{data.weather.updatedAt}</div>
                            )}
                            <div className="mt-8 grid grid-cols-2 gap-12 text-center">
                            <div>
                                <div className={`text-xs font-semibold uppercase tracking-[0.08em] ${surface.label}`}>{data.weather.humidityLabel || 'Humidity'}</div>
                                <div className={`text-xl font-semibold ${surface.heading}`}>{data.weather.humidity}</div>
                            </div>
                                <div>
                                <div className={`text-xs font-semibold uppercase tracking-[0.08em] ${surface.label}`}>Location</div>
                                <div className={`text-xl font-semibold ${surface.heading}`}>{data.weather.location}</div>
                            </div>
                            </div>
                    </div>
                )}

                {data.type === 'list' && data.results && (
                        <div className="flex-1 overflow-y-auto custom-scrollbar pr-2">
                        <div className={`mb-4 border-b pb-2 text-sm font-semibold ${surface.divider} ${surface.body}`}>Search results: {data.results.length}</div>
                        <div className="space-y-3">
                            {data.results.map((item, idx) => (
                                <a key={idx} href={item.link} target="_blank" rel="noreferrer" className={`group block p-4 transition ${surface.card} ${surface.cardHover}`}>
                                    <div className={`mb-1 text-base font-semibold ${getTextColor()} ${isGlass ? 'group-hover:text-[#9ff0dc]' : 'group-hover:text-blue-700'}`}>{item.title}</div>
                                    <div className={`line-clamp-2 text-sm leading-5 ${surface.body}`}>{item.snippet}</div>
                                </a>
                            ))}
                        </div>
                        </div>
                )}

                {data.type === 'image_grid' && data.images && (
                    <div className="flex-1 overflow-y-auto custom-scrollbar pr-2">
                         <div className={`mb-4 border-b pb-2 text-sm font-semibold ${surface.divider} ${surface.body}`}>Visual records: {data.images.length}</div>
                         <div className="grid grid-cols-2 gap-3">
                            {data.images.map((img, idx) => (
                                <div key={idx} className={`group relative aspect-video overflow-hidden transition ${surface.card} ${surface.cardHover}`}>
                                    <img
                                        src={img.url}
                                        alt={img.caption}
                                        className={`w-full h-full ${img.fit === 'contain' ? 'object-contain' : 'object-cover'} opacity-80 group-hover:opacity-100 transition-opacity`}
                                        onError={(e) => {
                                            (e.target as HTMLImageElement).src = 'https://placehold.co/600x400/000000/06b6d4?text=IMG_ERR';
                                        }}
                                    />
                                    <div className={`absolute bottom-0 left-0 right-0 translate-y-full p-2 transition-transform group-hover:translate-y-0 ${isGlass ? 'bg-[#0E0F13]/85 backdrop-blur-sm' : 'bg-white/90 shadow-sm backdrop-blur-sm'}`}>
                                        <p className={`truncate text-xs ${isGlass ? 'text-white/75' : 'text-slate-700'}`}>{img.caption}</p>
                                    </div>
                                </div>
                            ))}
                         </div>
                    </div>
                )}

                {data.type === 'file_confirmation' && data.file && (
                     <div className="flex-1 flex flex-col items-center justify-center">
                        <div className={`mb-6 flex h-20 w-20 animate-pulse items-center justify-center ${isGlass ? 'rounded-[8px] border border-[#2DD4A8]/25 bg-[#2DD4A8]/10' : 'rounded-md border border-blue-100 bg-blue-50'}`}>
                            <svg className={`h-10 w-10 ${isGlass ? 'text-[#2DD4A8]' : 'text-blue-600'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                        </div>
                        <div className={`mb-2 text-2xl font-semibold ${getTextColor()}`}>File saved</div>
                        <div className={`mb-1 text-lg font-semibold ${surface.heading}`}>{data.file.name}</div>
                        <div className={`text-xs font-semibold uppercase tracking-[0.08em] ${surface.label}`}>
                            Size: {data.file.size} / Type: {data.file.type.split('/')[1]?.toUpperCase() || 'DATA'}
                        </div>
                     </div>
                )}

                {data.type === 'info' && data.info && (
                        <div className="flex-1 flex flex-col justify-center max-w-2xl mx-auto text-center">
                            <h2 className={`mb-6 text-3xl font-semibold ${getTextColor()}`}>{data.info.title}</h2>
                            <p className={`text-sm leading-6 ${surface.body}`}>{data.info.description}</p>
                            {Boolean(data.results?.length) && (
                                <ul aria-label="Sources" className="mt-4 space-y-2 text-sm">
                                    {data.results!.map((source, index) => (
                                        <li key={index}>
                                            <a href={source.link} target="_blank" rel="noreferrer" className={`underline ${getTextColor()}`}>{source.title}</a>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                )}

                {data.type === 'none' && (
                    <div className="flex-1 flex items-center justify-center">
                        <div className={`flex h-72 w-72 items-center justify-center rounded-full border ${isGlass ? 'border-white/[0.08] bg-white/[0.02]' : 'border-slate-200 bg-white'}`}>
                            <div className={`flex h-52 w-52 items-center justify-center rounded-full border border-dashed ${isGlass ? 'border-white/[0.08]' : 'border-slate-200'}`}>
                              <div className={`h-20 w-20 rounded-full border ${isGlass ? 'border-[#2DD4A8]/25 bg-[#2DD4A8]/10' : 'border-blue-100 bg-blue-50'}`}></div>
                            </div>
                        </div>
                        <div className={`absolute text-xs font-semibold uppercase tracking-[0.16em] ${isGlass ? 'text-white/35' : 'text-slate-400'}`}>System standby</div>
                    </div>
                )}
            </div>
        )}
    </div>
  );
};
