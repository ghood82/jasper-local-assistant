import path from 'path';
import { normalizeProviderSetupValue } from './utils/providerSetupValues.js';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
const releaseIdentity = createRequire(import.meta.url)(path.resolve(process.cwd(), 'desktop/releaseIdentity.cjs'));
import { barehandsAssets } from './scripts/barehands-vite.mjs';

export default defineConfig(({ mode, command }) => {
    const env = Object.fromEntries(Object.entries(loadEnv(mode, '.', '')).map(([key, value]) => [key, normalizeProviderSetupValue(value)]));
    const barehandsEvaluation = env.JASPER_ENABLE_BAREHANDS_EVALUATION === '1';
    // Every distributable build, including custom staging modes, must exclude
    // developer credential/config injection. Local dev opt-in remains explicit.
    const clientExposureFlags = ['JASPER_EXPOSE_CLIENT_PROVIDER_KEYS', 'JASPER_EXPOSE_CLIENT_OAUTH_CONFIG', 'JASPER_EXPOSE_CLIENT_MAPBOX_CONFIG'];
    if (command === 'build' && clientExposureFlags.some(flag => env[flag] === '1')) {
      throw new Error(
        'Refusing to build: unset client provider/OAuth/Mapbox exposure flags for all distributable builds.'
      );
    }
    const exposeClientProviderKeys =
      command === 'serve' && mode !== 'production' && env.JASPER_EXPOSE_CLIENT_PROVIDER_KEYS === '1';
    const exposeClientOauthConfig =
      command === 'serve' && mode !== 'production' && env.JASPER_EXPOSE_CLIENT_OAUTH_CONFIG === '1';
    const exposeClientMapboxConfig =
      command === 'serve' && mode !== 'production' && env.JASPER_EXPOSE_CLIENT_MAPBOX_CONFIG === '1';

    let buildSource: unknown;
    let buildOutput: string;
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        watch: {
          ignored: ['**/.jasper-autonomy/**'],
        },
      },
      optimizeDeps: {
        // Scan only the real app entry. Pages under public/ (for example
        // jasper-memory-neural.html) resolve their imports through their own
        // CDN importmaps and must not be crawled for npm packages.
        entries: ['index.html'],
        // Pre-bundle dependencies that are only reached through dynamic
        // imports (lazy voice services, Gemini SDK). Without this, the dev
        // optimizer discovers them mid-session on a cold cache and forces a
        // full page reload, which drops in-flight UI state (and breaks e2e).
        include: ['@google/genai', 'motion/react', '@openai/agents/realtime', 'maplibre-gl', 'three',
          'three/examples/jsm/postprocessing/EffectComposer.js',
          'three/examples/jsm/postprocessing/RenderPass.js',
          'three/examples/jsm/postprocessing/UnrealBloomPass.js'],
      },
      plugins: [react(), barehandsAssets({ enabled: barehandsEvaluation, root: process.cwd() }), {
        name: 'jasper-build-identity',
        apply: 'build',
        buildStart() {
          buildSource = releaseIdentity.sourceIdentity(process.cwd());
        },
        configResolved(config) { buildOutput = path.resolve(config.root, config.build.outDir); },
        // Run after asset-copy plugins as well as Rollup writes, including public/.
        closeBundle: { order: 'post', sequential: true, handler() {
          releaseIdentity.writeBuiltIdentity(process.cwd(), buildSource, buildOutput);
        } },
      }],
      define: {
        'import.meta.env.JASPER_BAREHANDS_EVALUATION': JSON.stringify(barehandsEvaluation),
        'process.env.API_KEY': JSON.stringify(exposeClientProviderKeys ? env.GEMINI_API_KEY : ''),
        'process.env.GEMINI_API_KEY': JSON.stringify(exposeClientProviderKeys ? env.GEMINI_API_KEY : ''),
        'process.env.JASPER_AI_PROVIDER': JSON.stringify(env.JASPER_AI_PROVIDER || 'gemini'),
        'process.env.OPENAI_TEXT_MODEL': JSON.stringify(env.OPENAI_TEXT_MODEL || 'gpt-5.5'),
        'process.env.OPENAI_IMAGE_MODEL': JSON.stringify(env.OPENAI_IMAGE_MODEL || 'gpt-image-1'),
        'process.env.OPENAI_REALTIME_MODEL': JSON.stringify(env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1'),
        'process.env.OPENAI_REALTIME_FALLBACK_MODEL': JSON.stringify(env.OPENAI_REALTIME_FALLBACK_MODEL || 'gpt-realtime-2'),
        'process.env.OPENAI_REALTIME_REASONING_EFFORT': JSON.stringify(env.OPENAI_REALTIME_REASONING_EFFORT || 'low'),
        'process.env.JASPER_UI_SHELL_DEFAULT': JSON.stringify(env.JASPER_UI_SHELL_DEFAULT || 'classic'),
        'process.env.OPENAI_REALTIME_VOICE': JSON.stringify(env.OPENAI_REALTIME_VOICE || 'cedar'),
        'process.env.JASPER_DEFAULT_VOICE_PROVIDER': JSON.stringify(env.JASPER_DEFAULT_VOICE_PROVIDER || ''),
        'process.env.JASPER_GOOGLE_DEVELOPER_SETUP': JSON.stringify(exposeClientOauthConfig ? '1' : '0'),
        'process.env.GOOGLE_CLIENT_ID': JSON.stringify(exposeClientOauthConfig ? env.GOOGLE_CLIENT_ID : ''),
        'process.env.ELEVENLABS_API_KEY': JSON.stringify(exposeClientProviderKeys ? env.ELEVENLABS_API_KEY : ''),
        'process.env.ELEVENLABS_VOICE_ID': JSON.stringify(exposeClientProviderKeys ? env.ELEVENLABS_VOICE_ID : ''),
        'process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID': JSON.stringify(exposeClientProviderKeys ? env.ELEVENLABS_SPAM_CALLER_VOICE_ID : ''),
        'process.env.ELEVENLABS_TTS_MODEL': JSON.stringify(env.ELEVENLABS_TTS_MODEL),
        'process.env.ELEVENLABS_OUTPUT_FORMAT': JSON.stringify(env.ELEVENLABS_OUTPUT_FORMAT),
        'process.env.ELEVENLABS_SPEED': JSON.stringify(env.ELEVENLABS_SPEED),
        'process.env.ELEVENLABS_OPTIMIZE_STREAMING_LATENCY': JSON.stringify(env.ELEVENLABS_OPTIMIZE_STREAMING_LATENCY),
        'process.env.JASPER_TIMEZONE': JSON.stringify(env.JASPER_TIMEZONE || ''),
        'process.env.JASPER_MAPBOX_STYLE_URL': JSON.stringify(exposeClientMapboxConfig ? env.JASPER_MAPBOX_STYLE_URL : ''),
        'process.env.JASPER_MAPBOX_ACCESS_TOKEN': JSON.stringify(exposeClientMapboxConfig ? env.JASPER_MAPBOX_ACCESS_TOKEN : ''),
        'process.env.JASPER_WEATHER_LOCATION': JSON.stringify(env.JASPER_WEATHER_LOCATION),
        'import.meta.env.JASPER_WEATHER_LOCATION': JSON.stringify(env.JASPER_WEATHER_LOCATION)
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
