// A tiny MCP server over stdio, used only by scripts/extensions-smoke.mjs.
import readline from 'node:readline';

const tools = [
  { name: 'echo', description: 'Echo text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'env_check', description: 'Says whether the token variable arrived.', inputSchema: { type: 'object', properties: {} } },
];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  const reply = result => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
  if (message.method === 'initialize') return reply({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake-stdio', version: '1' } });
  if (message.method === 'tools/list') return reply({ tools });
  if (message.method === 'tools/call') {
    const { name, arguments: args = {} } = message.params || {};
    if (name === 'echo') return reply({ content: [{ type: 'text', text: `stdio says: ${args.text}` }] });
    if (name === 'env_check') return reply({ content: [{ type: 'text', text: `token=${process.env.FAKE_TOKEN ? 'present' : 'missing'} node_options=${process.env.NODE_OPTIONS ? 'set' : 'unset'}` }] });
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown method' } })}\n`);
});
