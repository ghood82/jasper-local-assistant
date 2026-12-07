import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.resolve(file), 'utf8');

const appSource = read('App.tsx');
const toolLogicSource = read('utils/toolLogic.ts');
const localAgentSource = read('server/localAgent.mjs');
const jarvisServiceSource = read('services/jarvisService.ts');
const computerAgentSource = read('utils/computerAgent.ts');
const constantsSource = read('constants.ts');
const typesSource = read('types.ts');
const visualDisplaySource = read('components/VisualDisplay.tsx');

if (!/export const isWeatherSearchQuery/.test(toolLogicSource)) {
  throw new Error('Weather query detection must be exported for UI routing.');
}

if (!/export const getWeatherSearchLocation/.test(toolLogicSource)) {
  throw new Error('Weather location extraction must be exported so App can repair follow-up weather queries.');
}

if (!/high\|low/.test(toolLogicSource) || !/today\|tomorrow\|tonight/.test(toolLogicSource)) {
  throw new Error('Weather query detection must include high/low follow-ups such as "high today".');
}

if (!/type OpenMeteoCurrentWeather = \{[\s\S]*time\?: string;[\s\S]*interval\?: number;/.test(toolLogicSource)) {
  throw new Error('Current weather must keep the Open-Meteo observation time and refresh interval.');
}

if (!/as of \$\{observedAt\} local time/.test(toolLogicSource) || !/updatedAt: updateLabel/.test(toolLogicSource)) {
  throw new Error('Current weather responses must expose the Open-Meteo observation time in speech and visual data.');
}

if (/\\b\(today\|forecast\)\\b/.test(toolLogicSource)) {
  throw new Error('"Weather today" should stay on current conditions; only explicit forecast language should use the daily forecast path.');
}

if (!/updatedAt\?: string;/.test(typesSource) || !/data\.weather\.updatedAt/.test(visualDisplaySource)) {
  throw new Error('Weather visual cards must render the update timestamp.');
}

if (!/const shouldShowVisualInOrbMode = \(data: VisualData\) => ORB_MODE_VISUAL_TYPES\.has\(data\.type\) \|\| isGeminiLiveModelUnavailableNotice\(data\);/.test(appSource)) {
  throw new Error('Orb Mode must use an explicit allowlist for visual surfaces instead of showing every visual/search state.');
}

if (!/const orbModeHasVisual = isSimpleOrbMode && shouldShowVisualInOrbMode\(visualData\);/.test(appSource)) {
  throw new Error('Orb Mode visuals must not be driven by processing state or voice-only HUD media.');
}

if (/<FloatingHudLayer\s+isOrbMode/.test(appSource)) {
  throw new Error('The floating AI news HUD must stay hidden in Orb Mode.');
}

if (!/onClose\?: \(\) => void;/.test(visualDisplaySource) || !/aria-label="Close display"/.test(visualDisplaySource)) {
  throw new Error('VisualDisplay must expose a visible close control for displayed surfaces.');
}

const googleSearchCtorIndex = toolLogicSource.indexOf('const searchAi = new GoogleGenAI');
const weatherBranchIndex = toolLogicSource.indexOf('if (isWeatherQuery)');
if (googleSearchCtorIndex !== -1 && weatherBranchIndex !== -1 && googleSearchCtorIndex < weatherBranchIndex) {
  throw new Error('Open-Meteo weather lookup must not depend on constructing the Google search client first.');
}

const searchCaseStart = appSource.indexOf('const rawSearchQuery = String(args?.query || \'\').trim();');
const searchCaseEnd = appSource.indexOf('const searchResult = await executeWebSearch', searchCaseStart);
if (searchCaseStart === -1 || searchCaseEnd === -1) {
  throw new Error('Could not locate performGoogleSearch handling in App.tsx.');
}

const searchBlock = appSource.slice(searchCaseStart, searchCaseEnd);
if (!/isWeatherSearchQuery\(rawSearchQuery\)/.test(searchBlock) || !/segmentKey:\s*'local_weather'/.test(searchBlock)) {
  throw new Error('Weather searches must automatically switch the HUD to the local weather map feed.');
}

if (!/lastWeatherLocationRef/.test(appSource) || !/buildWeatherContextSearchQuery\(rawSearchQuery, currentWeatherLocation\)/.test(searchBlock)) {
  throw new Error('Weather follow-up searches must reuse the last weather location when the query omits a city.');
}

if (/ignoring previous context/.test(jarvisServiceSource)) {
  throw new Error('Search tool instructions must not tell the model to ignore prior context; weather follow-ups need context.');
}

if (!/Use this immediately instead of offering to search websites later/.test(jarvisServiceSource) || !/For weather follow-ups/.test(jarvisServiceSource)) {
  throw new Error('Search tool instructions must proactively search and carry forward weather follow-up context.');
}

if (!/action:\s*'heal_jasper_failure'/.test(localAgentSource) || !/case 'heal_jasper_failure':/.test(localAgentSource)) {
  throw new Error('Jasper self-healing must be exposed through the local-agent capability list and action switch.');
}

if (!/runSelfModify\(\{\s*\.\.\.args,\s*action:\s*'heal_failure'/s.test(localAgentSource)) {
  throw new Error('heal_jasper_failure must route through the guarded heal_failure autonomy path.');
}

if (!/case 'self_modify_status':/.test(localAgentSource) || !/runSelfModify\(\{\s*action:\s*'status'\s*\}\)/.test(localAgentSource)) {
  throw new Error('Self-healing status must be exposed without starting a repair.');
}

if (!/heal_jasper_failure/.test(jarvisServiceSource) || !/self_modify_status/.test(jarvisServiceSource)) {
  throw new Error('Jasper voice tools must advertise self-healing actions.');
}

if (!/saved preferences, prior decisions, chosen names/.test(jarvisServiceSource)) {
  throw new Error('Memory tool instructions must route prior-decision/name questions to memory search.');
}

if (!/what did we decide\/call\/name/.test(constantsSource)) {
  throw new Error('System instruction must route natural-language prior-decision questions to memory search.');
}

if (!/action === 'heal_jasper_failure'/.test(computerAgentSource) || !/action === 'self_modify_status'/.test(computerAgentSource)) {
  throw new Error('Computer-agent summaries must handle self-healing actions.');
}

if (!/function codexReasoningEffortFallback/.test(localAgentSource)) {
  throw new Error('Codex generated-app runner must normalize reasoning effort before invoking codex exec.');
}

if (!/model_reasoning_effort="\$\{reasoningEffort\}"/.test(localAgentSource)) {
  throw new Error('Codex generated-app runner must override model_reasoning_effort to avoid unsupported local xhigh config.');
}

const codexModelFallbackStart = localAgentSource.indexOf('function argsCodexModelFallback');
const codexModelFallbackEnd = localAgentSource.indexOf('function codexReasoningEffortFallback', codexModelFallbackStart);
const codexModelFallbackBlock = localAgentSource.slice(codexModelFallbackStart, codexModelFallbackEnd);
if (codexModelFallbackStart === -1 || codexModelFallbackEnd === -1) {
  throw new Error('Codex generated-app runner must expose a model fallback block.');
}

if (/OPENAI_TEXT_MODEL/.test(codexModelFallbackBlock)) {
  throw new Error('Codex generated-app runner must not inherit OPENAI_TEXT_MODEL because newer chat models can be incompatible with the installed Codex CLI.');
}

if (!/function codexCliCompatibleModelFallback/.test(localAgentSource) || !/gpt-5\.2/.test(codexModelFallbackBlock)) {
  throw new Error('Codex generated-app runner must default to a known Codex-CLI-compatible model.');
}

if (!/function codexOutputRequiresNewerCli/.test(localAgentSource) || !/combineCodexFallbackOutput/.test(localAgentSource)) {
  throw new Error('Codex generated-app runner must detect newer-CLI model errors and retry with the compatibility model.');
}

const generateImageHelperStart = appSource.indexOf('const executeGenerateImageTool = async');
const generateImageHelperEnd = appSource.indexOf('const handleToolCallCore = async', generateImageHelperStart);
if (generateImageHelperStart === -1 || generateImageHelperEnd === -1) {
  throw new Error('Could not locate shared generateImage handling in App.tsx.');
}

const generateImageBlock = appSource.slice(generateImageHelperStart, generateImageHelperEnd);
if (!/const recentUserRequest = getRecentUserRequestText\(\);/.test(generateImageBlock) || !/shouldUseCameraForImageGeneration\(visualContextIntentText, Boolean\(imageArgs\?\.useVisualContext\)\)/.test(generateImageBlock)) {
  throw new Error('Image generation must normalize and infer camera visual context before provider routing.');
}

// Settings › AI Models › Making pictures picks OpenAI or Gemini; "auto" follows the tool mode.
if (!/const openAIImages = usesOpenAIForImages\(getImageProvider\(\), isOpenAIToolMode\);/.test(generateImageBlock)
  || !/openAIImages\s*\?\s*getConfiguredGoogleApiKey\(\)\s*:\s*await resolveGoogleApiKey\(\)/.test(generateImageBlock)) {
  throw new Error('OpenAI picture visual edits must be allowed to use a configured Gemini key without prompting.');
}

if (!/useVisualContext && googleApiKey/.test(generateImageBlock) || !/Gemini visual edit with OpenAI fallback/.test(generateImageBlock)) {
  throw new Error('Camera-based image edits must prefer the Gemini visual edit path when a Google key is configured.');
}

if (!/catch \(geminiVisualEditError: any\)/.test(generateImageBlock) || !/Trying OpenAI image edit/.test(generateImageBlock)) {
  throw new Error('OpenAI Tool Mode must retain OpenAI image edit fallback if Gemini visual edit fails.');
}

const analyzeCameraCaseStart = appSource.lastIndexOf('case ToolName.ANALYZE_CAMERA:');
const analyzeCameraCaseEnd = appSource.indexOf('case ToolName.ANALYZE_SCREEN:', analyzeCameraCaseStart);
if (analyzeCameraCaseStart === -1 || analyzeCameraCaseEnd === -1) {
  throw new Error('Could not locate analyzeCameraFrame handling in App.tsx.');
}

const analyzeCameraBlock = appSource.slice(analyzeCameraCaseStart, analyzeCameraCaseEnd);
if (!/isCameraImageEditRequest\(cameraQuestion\)/.test(analyzeCameraBlock) || !/cameraImageEditPrompt\(cameraQuestion\)/.test(analyzeCameraBlock)) {
  throw new Error('Camera cartoon/style edit requests misrouted to analyzeCameraFrame must be rerouted to image generation.');
}

if (!/take a picture of me and make a cartoon/.test(constantsSource) || !/useVisualContext: true\\` instead/.test(constantsSource)) {
  throw new Error('Base prompt must route camera-to-cartoon requests to generateImage with visual context.');
}

if (!/take a picture of me and make a cartoon/.test(jarvisServiceSource) || !/Do not use this for camera\/photo requests that ask to cartoon/.test(jarvisServiceSource)) {
  throw new Error('Live tool declarations must route camera-to-cartoon requests away from analyzeCameraFrame.');
}

console.log('Jasper routing smoke checks passed.');
