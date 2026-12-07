
// @google/genai is dynamically imported where used to keep it out of the main bundle.
import { APP_SCHEMES, GEMINI_TEXT_MODEL } from '../constants';
import { VisualData } from '../types';
import { executeLocalAgentAction } from './computerAgent';
import { readWeatherLocation } from './personalSettings';
import { answerVisionWithFallback, describeGeminiVisionFailure, describeVisionProvider } from './visionFallback.js';
import { NO_SOURCES_NOTE, agentSearchFailureText, groundedSourcesFromGemini, searchCardFromGemini, searchFailureText, searchResultFromAgent, searchThroughAgent } from './searchFallback.js';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

const OPENAI_IMAGE_AGENT_TIMEOUT_MS = 120000;
const OPENAI_SEARCH_AGENT_TIMEOUT_MS = 60000;

/** Set on a search result that the local agent's provider produced because Gemini could not. */
export type ProviderFallback = { reason: string; provider: string; model: string };

type OpenMeteoGeocodeResult = {
  name: string;
  latitude: number;
  longitude: number;
  admin1?: string;
  country_code?: string;
};

type OpenMeteoCurrentWeather = {
  time?: string;
  interval?: number;
  temperature_2m?: number;
  relative_humidity_2m?: number;
  weather_code?: number;
  wind_speed_10m?: number;
};

type OpenMeteoDailyWeather = {
  time?: string[];
  weather_code?: number[];
  temperature_2m_max?: number[];
  temperature_2m_min?: number[];
  precipitation_probability_max?: number[];
  wind_speed_10m_max?: number[];
};

type OpenMeteoWeatherResponse = {
  current?: OpenMeteoCurrentWeather;
  daily?: OpenMeteoDailyWeather;
  timezone?: string;
  timezone_abbreviation?: string;
};

type ParsedWeatherLocation = {
  searchName: string;
  stateHint?: string;
};

type WeatherDateIntent = {
  mode: 'current' | 'daily';
  dayOffset: number;
  label: string;
};

const getDefaultWeatherLocation = () => {
  const viteEnv = ((import.meta as any).env || {}) as Record<string, string | undefined>;
  const processEnv = typeof process !== 'undefined' ? process.env : {};
  // The city saved in Settings wins; the env value is a developer default.
  return readWeatherLocation() || (viteEnv.JASPER_WEATHER_LOCATION || processEnv.JASPER_WEATHER_LOCATION || '').trim();
};

const US_STATE_ALIASES: Record<string, string> = {
  al: 'alabama',
  alabama: 'alabama',
  ak: 'alaska',
  alaska: 'alaska',
  az: 'arizona',
  arizona: 'arizona',
  ar: 'arkansas',
  arkansas: 'arkansas',
  ca: 'california',
  california: 'california',
  co: 'colorado',
  colorado: 'colorado',
  ct: 'connecticut',
  connecticut: 'connecticut',
  de: 'delaware',
  delaware: 'delaware',
  fl: 'florida',
  florida: 'florida',
  ga: 'georgia',
  georgia: 'georgia',
  hi: 'hawaii',
  hawaii: 'hawaii',
  id: 'idaho',
  idaho: 'idaho',
  il: 'illinois',
  illinois: 'illinois',
  in: 'indiana',
  indiana: 'indiana',
  ia: 'iowa',
  iowa: 'iowa',
  ks: 'kansas',
  kansas: 'kansas',
  ky: 'kentucky',
  kentucky: 'kentucky',
  la: 'louisiana',
  louisiana: 'louisiana',
  me: 'maine',
  maine: 'maine',
  md: 'maryland',
  maryland: 'maryland',
  ma: 'massachusetts',
  massachusetts: 'massachusetts',
  mi: 'michigan',
  michigan: 'michigan',
  mn: 'minnesota',
  minnesota: 'minnesota',
  ms: 'mississippi',
  mississippi: 'mississippi',
  mo: 'missouri',
  missouri: 'missouri',
  mt: 'montana',
  montana: 'montana',
  ne: 'nebraska',
  nebraska: 'nebraska',
  nv: 'nevada',
  nevada: 'nevada',
  nh: 'new hampshire',
  'new hampshire': 'new hampshire',
  nj: 'new jersey',
  'new jersey': 'new jersey',
  nm: 'new mexico',
  'new mexico': 'new mexico',
  ny: 'new york',
  'new york': 'new york',
  nc: 'north carolina',
  'north carolina': 'north carolina',
  nd: 'north dakota',
  'north dakota': 'north dakota',
  oh: 'ohio',
  ohio: 'ohio',
  ok: 'oklahoma',
  oklahoma: 'oklahoma',
  or: 'oregon',
  oregon: 'oregon',
  pa: 'pennsylvania',
  pennsylvania: 'pennsylvania',
  ri: 'rhode island',
  'rhode island': 'rhode island',
  sc: 'south carolina',
  'south carolina': 'south carolina',
  sd: 'south dakota',
  'south dakota': 'south dakota',
  tn: 'tennessee',
  tennessee: 'tennessee',
  tx: 'texas',
  texas: 'texas',
  ut: 'utah',
  utah: 'utah',
  vt: 'vermont',
  vermont: 'vermont',
  va: 'virginia',
  virginia: 'virginia',
  wa: 'washington',
  washington: 'washington',
  wv: 'west virginia',
  'west virginia': 'west virginia',
  wi: 'wisconsin',
  wisconsin: 'wisconsin',
  wy: 'wyoming',
  wyoming: 'wyoming',
};

const WEATHER_CODE_LABELS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Light freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Light freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

const cleanWeatherLocation = (value: string) =>
  value
    .replace(/\b(right now|currently|today|tonight|tomorrow|tmrw|next day|this morning|this afternoon|this evening|outside|please)\b/gi, ' ')
    .replace(/[?.!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const isUsableWeatherLocation = (value: string) => {
  const normalized = value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  const genericTokens = new Set([
    'weather',
    'temperature',
    'forecast',
    'rain',
    'snow',
    'wind',
    'humidity',
    'conditions',
    'condition',
    'what',
    'whats',
    'is',
    'the',
    'local',
    'current',
    'now',
    'today',
    'near',
    'me',
    'outside',
    'tell',
    'show',
    'give',
    'please',
    'right',
  ]);
  return normalized.split(' ').some(token => !genericTokens.has(token));
};

const extractWeatherLocation = (query: string) => {
  if (/\bnear me\b/i.test(query)) return null;

  const prepositionParts = query.split(/\b(?:in|for|at)\b/i).slice(1).reverse();
  for (const part of prepositionParts) {
    const location = cleanWeatherLocation(part);
    if (isUsableWeatherLocation(location)) return location;
  }

  const stripped = cleanWeatherLocation(
    query
      .replace(/\b(what'?s|what is|how'?s|how is|tell me|show me|give me)\b/gi, ' ')
      .replace(/\b(the|local|current|weather|temperature|forecast|rain|snow|wind|humidity|conditions?)\b/gi, ' ')
      .replace(/\b(in|for|at)\b/gi, ' ')
  );

  return isUsableWeatherLocation(stripped) ? stripped : null;
};

export const getWeatherSearchLocation = (query: string) => extractWeatherLocation(query);

const getWeatherDateIntent = (query: string): WeatherDateIntent => {
  const normalized = query.toLowerCase().replace(/[?.!]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(tomorrow|tmrw|next day)\b/.test(normalized)) {
    return { mode: 'daily', dayOffset: 1, label: 'tomorrow' };
  }

  const wantsCurrent = /\b(now|right now|current|currently)\b/.test(normalized);
  const wantsDailyForecast = /\b(forecast|high|low|chance|precipitation|later|tonight)\b/.test(normalized);
  if (wantsDailyForecast && !wantsCurrent) {
    return { mode: 'daily', dayOffset: 0, label: 'today' };
  }

  return { mode: 'current', dayOffset: 0, label: 'current' };
};

const formatWeatherLocation = (location: OpenMeteoGeocodeResult) =>
  [location.name, location.admin1, location.country_code].filter(Boolean).join(', ');

const formatOpenMeteoLocalTime = (value?: string) => {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (match) {
    const hour = Number(match[4]);
    const minute = match[5];
    const hour12 = hour % 12 || 12;
    const suffix = hour >= 12 ? 'PM' : 'AM';
    return `${hour12}:${minute} ${suffix}`;
  }

  const parsed = new Date(String(value || ''));
  if (Number.isNaN(parsed.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(parsed);
};

const formatWeatherUpdateLabel = (time?: string, intervalSeconds?: number) => {
  const observedAt = formatOpenMeteoLocalTime(time);
  if (!observedAt) return '';

  const intervalMinutes = typeof intervalSeconds === 'number' && intervalSeconds > 0
    ? Math.max(1, Math.round(intervalSeconds / 60))
    : null;
  return intervalMinutes ? `Updated ${observedAt} (${intervalMinutes}-min feed)` : `Updated ${observedAt}`;
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parseWeatherLocation = (requestedLocation: string): ParsedWeatherLocation => {
  const normalized = requestedLocation.replace(/\s+/g, ' ').trim();
  const commaParts = normalized.split(',').map(part => part.trim()).filter(Boolean);
  const cityPart = commaParts[0] || normalized;
  let stateHint: string | undefined;
  let searchName = cityPart;

  if (commaParts.length > 1) {
    stateHint = US_STATE_ALIASES[commaParts[1].toLowerCase()];
  } else {
    const stateSuffix = Object.keys(US_STATE_ALIASES)
      .sort((a, b) => b.length - a.length)
      .find(alias => new RegExp(`\\b${escapeRegExp(alias).replace(/\\ /g, '\\s+')}\\b$`, 'i').test(normalized));

    if (stateSuffix) {
      stateHint = US_STATE_ALIASES[stateSuffix];
      searchName = normalized
        .replace(new RegExp(`\\b${escapeRegExp(stateSuffix).replace(/\\ /g, '\\s+')}\\b$`, 'i'), '')
        .replace(/[,\s]+$/g, '')
        .trim();
    }
  }

  return { searchName: searchName || normalized, stateHint };
};

const fetchOpenMeteoWeather = async (
  requestedLocation: string,
  addLog: LogFunction,
  dateIntent: WeatherDateIntent
): Promise<{ text: string, visualData: VisualData }> => {
  addLog(`Weather_Location: ${requestedLocation} (${dateIntent.label})`, 'SYSTEM');

  const parsedLocation = parseWeatherLocation(requestedLocation);
  const geocodeUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(parsedLocation.searchName)}&count=10&language=en&format=json`;
  const geocodeResponse = await fetch(geocodeUrl);
  if (!geocodeResponse.ok) throw new Error(`Weather geocoding failed (${geocodeResponse.status})`);

  const geocodeData = await geocodeResponse.json();
  const results = (geocodeData.results || []) as OpenMeteoGeocodeResult[];
  const location =
    (parsedLocation.stateHint
      ? results.find(result => result.admin1?.toLowerCase() === parsedLocation.stateHint)
      : undefined) ||
    results[0];
  if (!location) {
    return {
      text: `I could not find weather for ${requestedLocation}. Try a city and state, like Happy Valley, Oregon.`,
      visualData: {
        type: 'info',
        info: {
          title: 'Weather Location Needed',
          description: `No Open-Meteo location matched "${requestedLocation}".`,
        },
      },
    };
  }

  const displayLocation = formatWeatherLocation(location);

  if (dateIntent.mode === 'daily') {
    const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
    weatherUrl.searchParams.set('latitude', String(location.latitude));
    weatherUrl.searchParams.set('longitude', String(location.longitude));
    weatherUrl.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max');
    weatherUrl.searchParams.set('temperature_unit', 'fahrenheit');
    weatherUrl.searchParams.set('wind_speed_unit', 'mph');
    weatherUrl.searchParams.set('timezone', 'auto');
    weatherUrl.searchParams.set('forecast_days', String(Math.max(2, dateIntent.dayOffset + 1)));

    const weatherResponse = await fetch(weatherUrl);
    if (!weatherResponse.ok) throw new Error(`Weather forecast lookup failed (${weatherResponse.status})`);

    const weatherData = await weatherResponse.json() as OpenMeteoWeatherResponse;
    const daily = weatherData.daily as OpenMeteoDailyWeather | undefined;
    const index = Math.min(dateIntent.dayOffset, Math.max(0, (daily?.time?.length || 1) - 1));
    if (!daily || !daily.time?.[index]) throw new Error('Weather forecast returned no daily conditions.');

    const high = daily.temperature_2m_max?.[index];
    const low = daily.temperature_2m_min?.[index];
    const precipitation = daily.precipitation_probability_max?.[index];
    const maxWind = daily.wind_speed_10m_max?.[index];
    const condition = WEATHER_CODE_LABELS[daily.weather_code?.[index] ?? -1] || 'Forecast';
    const highText = typeof high === 'number' ? `${Math.round(high)}°F` : 'N/A';
    const lowText = typeof low === 'number' ? `${Math.round(low)}°F` : 'N/A';
    const precipitationText = typeof precipitation === 'number' ? `${Math.round(precipitation)}%` : 'N/A';
    const wind = typeof maxWind === 'number' ? `${Math.round(maxWind)} mph` : 'N/A';
    const displayDate = dateIntent.label === 'today' ? 'Today' : 'Tomorrow';

    return {
      text: `${displayDate}'s forecast in ${displayLocation}: high ${highText}, low ${lowText}, ${condition.toLowerCase()}, precipitation chance ${precipitationText}, wind up to ${wind}.`,
      visualData: {
        type: 'weather',
        weather: {
          location: `${displayLocation} (${displayDate})`,
          temperature: `${highText.replace('F', '')}/${lowText}`,
          condition,
          humidity: precipitationText,
          humidityLabel: 'Precip',
          wind: wind === 'N/A' ? wind : `${wind} max`,
        },
      },
    };
  }

  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.searchParams.set('latitude', String(location.latitude));
  weatherUrl.searchParams.set('longitude', String(location.longitude));
  weatherUrl.searchParams.set('current', 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m');
  weatherUrl.searchParams.set('temperature_unit', 'fahrenheit');
  weatherUrl.searchParams.set('wind_speed_unit', 'mph');
  weatherUrl.searchParams.set('timezone', 'auto');

  const weatherResponse = await fetch(weatherUrl);
  if (!weatherResponse.ok) throw new Error(`Weather lookup failed (${weatherResponse.status})`);

  const weatherData = await weatherResponse.json() as OpenMeteoWeatherResponse;
  const current = weatherData.current as OpenMeteoCurrentWeather | undefined;
  if (!current) throw new Error('Weather lookup returned no current conditions.');

  const temperature = typeof current.temperature_2m === 'number' ? `${Math.round(current.temperature_2m)}°F` : 'N/A';
  const humidity = typeof current.relative_humidity_2m === 'number' ? `${Math.round(current.relative_humidity_2m)}%` : 'N/A';
  const wind = typeof current.wind_speed_10m === 'number' ? `${Math.round(current.wind_speed_10m)} mph` : 'N/A';
  const condition = WEATHER_CODE_LABELS[current.weather_code ?? -1] || 'Current conditions';
  const observedAt = formatOpenMeteoLocalTime(current.time);
  const updateLabel = formatWeatherUpdateLabel(current.time, current.interval);
  if (current.time) {
    addLog(`Weather_Updated: ${current.time}${current.interval ? ` (${current.interval}s interval)` : ''}`, 'SYSTEM');
  }

  return {
    text: `Current weather in ${displayLocation}${observedAt ? ` as of ${observedAt} local time` : ''}: ${temperature}, ${condition.toLowerCase()}, humidity ${humidity}, wind ${wind}.`,
    visualData: {
      type: 'weather',
      weather: {
        location: displayLocation,
        temperature,
        condition,
        humidity,
        humidityLabel: 'Humidity',
        wind,
        updatedAt: updateLabel,
      },
    },
  };
};

/**
 * Handles opening applications via custom URI schemes.
 */
export const openAppProtocol = (appName: string, addLog: LogFunction): string => {
  const rawAppName = appName.toLowerCase();
  let appToLaunch = null;
  
  for (const [key, scheme] of Object.entries(APP_SCHEMES)) {
    if (rawAppName.includes(key)) {
      appToLaunch = scheme;
      break;
    }
  }

  if (appToLaunch) {
    try {
      window.open(appToLaunch, '_self');
      addLog(`Exec_Protocol: ${appToLaunch}`, 'SYSTEM');
      return `Opened ${appName}.`;
    } catch (e) {
      addLog(`Exec_Fail: ${appToLaunch}`, 'SYSTEM');
    }
  }

  if (rawAppName.includes('google')) {
    window.open('https://google.com', '_blank');
    return "Opened Google.";
  }

  return `Attempted to open ${appName}.`;
};

/**
 * Handles Web Search: weather from Open-Meteo (no key), everything else from
 * Gemini with Google Search, or from the local agent when no Google key is saved.
 */
export const isWeatherSearchQuery = (query: string) => {
  const normalized = String(query || '').toLowerCase().replace(/[?.!]/g, ' ').replace(/\s+/g, ' ').trim();
  return /\b(weather|temperature|forecast|rain|snow|wind|humidity|precipitation)\b/.test(normalized)
    || /\b(high|low)\b.*\b(today|tomorrow|tonight|forecast|temperature|temp|outside)\b/.test(normalized)
    || /\b(today|tomorrow|tonight)\b.*\b(high|low)\b/.test(normalized)
    || /\bchance\b.*\b(rain|snow|precipitation|showers|storm)\b/.test(normalized);
};

export const executeWebSearch = async (
  apiKey: string,
  query: string,
  addLog: LogFunction
): Promise<{ text: string, visualData: VisualData, fallback?: ProviderFallback }> => {
  if (!query) return { text: "Empty query.", visualData: { type: 'none' } };
  
  addLog(`Net_Query: ${query}`, 'SYSTEM');

  // Weather is answered without Gemini, so a failure there is not Gemini's.
  let askedGemini = false;
  try {
    const normalizedQuery = query.toLowerCase();
    const isWeatherQuery = isWeatherSearchQuery(normalizedQuery);

    if (isWeatherQuery) {
      const requestedLocation = extractWeatherLocation(query) || getDefaultWeatherLocation();
      const dateIntent = getWeatherDateIntent(query);
      if (!requestedLocation) {
        return {
          text: 'I need a city for the weather. Add your city in Settings, under About you, or ask for the weather in a specific city.',
          visualData: {
            type: 'info',
            info: {
              title: 'Weather Location Needed',
              description: 'Add your city in Settings, under About you, or name a city when you ask.',
            },
          },
        };
      }

      const weather = await fetchOpenMeteoWeather(requestedLocation, addLog, dateIntent);
      addLog('Weather Resolved.', 'SYSTEM');
      return weather;
    }

    // No Google key is saved, so Gemini is not asked: the local agent
    // searches with an account that is already on this Mac.
    if (!apiKey) {
      const answer = await searchThroughAgent(
        query,
        (action: string, args: { query: string }) => executeLocalAgentAction(action, args, OPENAI_SEARCH_AGENT_TIMEOUT_MS),
      );
      addLog(`Query Resolved: answered by ${describeVisionProvider(answer.provider)} (${answer.model}) through the local agent.`, 'SYSTEM');
      return { text: answer.text, visualData: answer.visualData as VisualData };
    }

    // Gemini with Google Search answers first. Only when Gemini cannot serve
    // the request does the local agent's web search (OpenAI) answer instead.
    askedGemini = true;
    const answer = await answerVisionWithFallback({
      askGemini: () => searchWithGemini(apiKey, query),
      askAgent: async () => searchResultFromAgent(
        await executeLocalAgentAction('openai_web_search', { query }, OPENAI_SEARCH_AGENT_TIMEOUT_MS),
      ),
    }, { what: 'search' });

    if (!answer.fellBack) {
      addLog(`Query Resolved.`, 'SYSTEM');
      return { text: answer.text, visualData: answer.visualData };
    }
    const fallback = { reason: answer.reason, provider: answer.provider, model: answer.model };
    addLog(`Query Resolved: ${describeGeminiVisionFailure(fallback.reason)}; answered by ${describeVisionProvider(fallback.provider)} (${fallback.model}) through the local agent.`, 'SYSTEM');
    return { text: answer.text, visualData: answer.visualData, fallback };

  } catch (e: any) {
    console.error("Search failed", e);
    const text = e?.noSearchProvider ? agentSearchFailureText(e) : askedGemini ? searchFailureText(e) : 'Search unavailable.';
    addLog(`Search Failed: ${text}`, 'SYSTEM');
    return { text, visualData: { type: 'none' } };
  }
};

/** One Gemini request with Google Search grounding. The card lists only the pages Gemini cited. */
const searchWithGemini = async (
  apiKey: string,
  query: string,
): Promise<{ text: string, visualData: VisualData }> => {
  const { GoogleGenAI } = await import('@google/genai');
  const searchAi = new GoogleGenAI({ apiKey });

  // Structured prompt to force the model to return JSON for our UI
  const prompt = `
      User Query: ${query}
      Perform a Google Search.
      OUTPUT: Start with a concise natural spoken summary. End with a valid JSON block:
      ___JSON_START___
      {
          "type": "weather" | "list" | "info" | "image_grid",
          "weather": { "location": "", "temperature": "", "condition": "", "humidity": "", "wind": "" },
          "results": [{ "title": "", "snippet": "" }],
          "info": { "title": "", "description": "" },
          "images": [{ "url": "", "caption": "" }]
      }
      ___JSON_END___

      Instructions:
      - If the query is about weather, set type to "weather". Fill location, temperature, condition, humidity, and wind from current search results. Keep the spoken summary to one sentence.
      - If the user query is asking for images (e.g. "images of X", "show me what X looks like"), set type to "image_grid" and try to populate the "images" array with valid image URLs found in the search results.
      - If no valid image URLs are found, default to "list" type with web results.
      - Return only one JSON block between the markers. Do not put markdown fences around it.
    `;

  const response = await searchAi.models.generateContent({
    model: GEMINI_TEXT_MODEL,
    contents: prompt,
    config: { tools: [{ googleSearch: {} }] }
  });

  const fullText = String(response.text || '');
  const jsonMatch = fullText.match(/___JSON_START___([\s\S]*?)___JSON_END___/);
  let parsed: any = null;
  if (jsonMatch && jsonMatch[1]) {
    try {
      parsed = JSON.parse(jsonMatch[1].replace(/```json/g, '').replace(/```/g, '').trim());
    } catch (e) {
      console.error("JSON Parse Error", e);
    }
  }
  const spokenText = fullText.replace(/___JSON_START___[\s\S]*/g, '').trim() || 'The search returned no answer.';
  const sources = groundedSourcesFromGemini(response);
  return {
    text: sources.length ? spokenText : `${spokenText} (${NO_SOURCES_NOTE})`,
    visualData: searchCardFromGemini(parsed, sources, spokenText) as VisualData,
  };
};

/**
 * Handles Image Generation and Editing.
 * Supports Hybrid Strategy: Imagen 4 Fast (Generation) -> Gemini Flash Image (Fallback/Edit).
 */
export const executeImageGeneration = async (
  apiKey: string,
  prompt: string,
  useVisualContext: boolean,
  isVisionActive: boolean,
  videoElement: HTMLVideoElement | null,
  addLog: LogFunction
): Promise<{ text: string, visualData: VisualData }> => {
  addLog(`Gen_Req: "${prompt}"`, 'SYSTEM');

  const { GoogleGenAI } = await import('@google/genai');
  const genAi = new GoogleGenAI({ apiKey });
  let imageUrl = '';
  let textResponse = '';
  let generationSuccessful = false;

  // 1. Attempt Imagen 4 Fast (Pure Generation)
  if (!useVisualContext) {
    try {
      const response = await genAi.models.generateImages({
        model: 'imagen-4.0-fast-generate-001',
        prompt: prompt,
        config: { numberOfImages: 1, aspectRatio: '16:9' }
      });
      const b64 = response.generatedImages?.[0]?.image?.imageBytes;
      if (b64) {
        imageUrl = `data:image/png;base64,${b64}`;
        generationSuccessful = true;
      }
    } catch (imagenError: any) {
      // Precise Error Handling for Imagen
      if (imagenError.status === 403 || imagenError.message?.includes('PERMISSION_DENIED')) {
          addLog('Imagen Access Denied (403). Switching to Flash Image.', 'SYSTEM');
      } else {
          addLog(`Imagen Error: ${imagenError.message || 'Unknown'}. Switching to Flash Image.`, 'SYSTEM');
      }
      console.warn("Imagen generation failed, falling back to Gemini Flash Image.", imagenError);
    }
  }

  // 2. Fallback / Editing: Gemini Flash Image
  // Executed if Imagen failed OR if we are doing image-to-image editing
  if (!generationSuccessful) {
    const parts: any[] = [{ text: prompt }];
    let config: any = {};

    if (useVisualContext) {
        // Visual Context Handling (Editing)
        if (!isVisionActive || !videoElement) {
           throw new Error("Camera unavailable for visual context.");
        }
        if (videoElement.readyState < 2 || videoElement.videoWidth <= 0 || videoElement.videoHeight <= 0) {
           throw new Error("Camera did not produce a usable frame for visual context.");
        }
        
        addLog("Capturing visual context for edit...", 'SYSTEM');
        const canvas = document.createElement('canvas');
        canvas.width = videoElement.videoWidth;
        canvas.height = videoElement.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.drawImage(videoElement, 0, 0);
            const base64Data = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
            parts.push({ inlineData: { mimeType: 'image/jpeg', data: base64Data } });
        }
    } else {
        // Strict prompt engineering to force image output instead of text
        parts[0].text = `[STRICT] Generate a high-quality image of: ${prompt}. RETURN ONLY IMAGE DATA. NO TEXT.`;
        config.systemInstruction = "You are an image generation engine. You DO NOT speak. You ONLY return the requested image binary data.";
    }

    try {
        const response = await genAi.models.generateContent({
            model: 'gemini-2.5-flash-image',
            contents: { parts: parts },
            config: config
        });

        if (response.candidates?.[0]?.content?.parts) {
            for (const part of response.candidates[0].content.parts) {
                if (part.inlineData && part.inlineData.data) {
                    const mimeType = part.inlineData.mimeType || 'image/png';
                    imageUrl = `data:${mimeType};base64,${part.inlineData.data}`;
                    break;
                } else if (part.text) {
                    textResponse += part.text;
                }
            }
        }
    } catch (flashError: any) {
        console.error("Flash Image Gen Failed", flashError);
        addLog(`Flash_Gen_Fail: ${flashError.message}`, 'SYSTEM');
        throw new Error(`Image generation failed completely: ${flashError.message}`);
    }
  }

  if (imageUrl) {
    addLog("Asset Generated.", 'SYSTEM');
    return {
        text: "Image generated successfully.",
        visualData: { type: 'image', image: { url: imageUrl, prompt } }
    };
  } else {
    // User-friendly error messages based on what happened
    if (textResponse) {
        // The model chatted instead of generating an image (Safety refusal or instruction drift)
        // Clean up the text response for speech
        const spokenError = textResponse.length > 100 ? "The model declined the request." : textResponse;
        throw new Error(`Generation declined. The system responded: "${spokenError}"`);
    } else {
        throw new Error("No image data returned from API. Please try again.");
    }
  }
};

export const executeOpenAIImageGeneration = async (
  prompt: string,
  useVisualContext: boolean,
  isVisionActive: boolean,
  videoElement: HTMLVideoElement | null,
  addLog: LogFunction,
  size: "1K" | "2K" | "4K" = "1K",
  confirmed = false
): Promise<{ text: string, visualData: VisualData }> => {
  addLog(`OpenAI_Gen_Req: "${prompt}"`, 'SYSTEM');

  let imageBase64 = '';
  if (useVisualContext) {
    if (!isVisionActive || !videoElement) {
      throw new Error("Camera unavailable for visual context.");
    }
    if (videoElement.readyState < 2 || videoElement.videoWidth <= 0 || videoElement.videoHeight <= 0) {
      throw new Error("Camera did not produce a usable frame for visual context.");
    }

    addLog("Capturing visual context for OpenAI edit...", 'SYSTEM');
    const canvas = document.createElement('canvas');
    canvas.width = videoElement.videoWidth;
    canvas.height = videoElement.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("Camera frame capture unavailable.");
    ctx.drawImage(videoElement, 0, 0);
    imageBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  }

  addLog("OpenAI image generation in progress; image edits can take up to two minutes.", 'SYSTEM');
  let result;
  try {
    result = await executeLocalAgentAction('openai_generate_image', {
      prompt,
      imageBase64,
      imageMimeType: imageBase64 ? 'image/jpeg' : '',
      size,
      // The helper asks for a yes before each picture unless the user chose
      // otherwise; this is true only once they said yes.
      ...(confirmed ? { confirmed: true } : {}),
    }, OPENAI_IMAGE_AGENT_TIMEOUT_MS);
  } catch (error: any) {
    const message = String(error?.message || error || '');
    if (/did not respond within/i.test(message)) {
      throw new Error('OpenAI image generation did not finish within two minutes. The local agent is running, but the image provider did not return a result in time.');
    }
    throw error;
  }

  if (!result.imageBase64) throw new Error(result.message || 'OpenAI returned no image data.');

  const mimeType = result.mimeType || 'image/png';
  addLog(`OpenAI_Asset_Generated: ${result.model || 'gpt-image-1'}`, 'SYSTEM');

  return {
    text: `Image generated with ${result.model || 'OpenAI Image Gen'}.`,
    visualData: {
      type: 'image',
      image: {
        url: `data:${mimeType};base64,${result.imageBase64}`,
        prompt,
      },
    },
  };
};

/**
 * Handles File Creation and Download.
 */
export const saveFileToSystem = (
    filename: string, 
    content: string, 
    mimeType: string = 'text/plain',
    addLog: LogFunction
): { text: string, visualData: VisualData } => {
    try {
        addLog(`IO_Write: ${filename}`, 'SYSTEM');
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        
        // Cleanup
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 100);

        const sizeInKB = (content.length / 1024).toFixed(2);
        
        return {
            text: `File ${filename} saved successfully.`,
            visualData: {
                type: 'file_confirmation',
                file: {
                    name: filename,
                    size: `${sizeInKB} KB`,
                    type: mimeType
                }
            }
        };

    } catch (e: any) {
        addLog(`IO_Fail: ${e.message}`, 'SYSTEM');
        return { 
            text: "Failed to save file.", 
            visualData: { type: 'none' }
        };
    }
};
