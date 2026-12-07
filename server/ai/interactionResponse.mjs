// Interactions API responses list content blocks under `outputs`; newer SDKs nest
// them as `steps[].content` on `model_output` steps. Accept both shapes.
function interactionContentBlocks(interaction) {
  const blocks = Array.isArray(interaction?.outputs) ? [...interaction.outputs] : [];
  for (const step of Array.isArray(interaction?.steps) ? interaction.steps : []) {
    if (step?.type !== 'model_output') continue;
    if (Array.isArray(step.content)) blocks.push(...step.content);
  }
  return blocks;
}

export function interactionText(interaction) {
  return interactionContentBlocks(interaction)
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('');
}

export function interactionSources(interaction) {
  const seen = new Set();
  return interactionContentBlocks(interaction)
    .filter(block => block?.type === 'text')
    .flatMap(block => block.annotations || [])
    .filter(annotation => annotation?.type === 'url_citation' && annotation.url)
    .map(annotation => {
      let host = '';
      try { host = new URL(annotation.url).hostname; } catch { /* keep empty */ }
      return { title: String(annotation.title || host || annotation.url), url: String(annotation.url) };
    })
    .filter(source => {
      if (seen.has(source.url)) return false;
      seen.add(source.url);
      return true;
    })
    .slice(0, 12);
}

export function assertInteractionCompleted(interaction) {
  if (interaction?.status && interaction.status !== 'completed') {
    throw new Error(`Gemini briefing interaction ended with status "${interaction.status}".`);
  }
}
