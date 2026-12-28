import { createSolidPngBuffer } from '../../packages/core/src/image-capability.ts';

// Un Codex de mentira en un proceso de verdad: Node, copiado como codex.exe, ejecuta el archivo `app-server` de su carpeta de trabajo.
// Contesta según CODEX_HOME, como el cliente: el perfil habitual carga unas instrucciones globales y la sesión emparejada no.
export function codexDouble(log: string, who: string): string {
  const image = createSolidPngBuffer(8, 8, [40, 110, 220, 255]).toString('base64');
  return `
const { appendFileSync, readFileSync } = require('node:fs');
const home = process.env.CODEX_HOME || 'habitual', paired = home.includes('codex-session-'), args = process.argv.slice(2);
const note = row => appendFileSync(${JSON.stringify(log)}, JSON.stringify(row) + '\\n');
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
const event = (method, params) => send({ method, params: { threadId: 'hilo', turnId: 'turno', ...params } });
const flags = (name, value) => args.flatMap((arg, i) => arg === name ? [[args[i + 1], value]] : []);
let image = false;
note({ started: home });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  const respond = result => send({ id, result });
  if (method === 'initialize') respond({ userAgent: 'arconte/0.163.0 (Windows 10.0.26300; x86_64)' });
  if (method === 'config/read') respond({ config: {
    features: Object.fromEntries([...flags('--disable', false), ...flags('--enable', true)]),
    model_provider: 'openai', chatgpt_base_url: 'https://chatgpt.com/backend-api/', web_search: 'disabled', project_doc_max_bytes: 0,
    history: { persistence: args.includes('history.persistence="none"') ? 'none' : 'save-all' }, notify: [], mcp_servers: {} } });
  if (method === 'account/read') {
    const email = paired ? readFileSync(${JSON.stringify(who)}, 'utf8') : 'habitual@arconte.invalid';
    respond({ account: email ? { type: 'chatgpt', email } : null });
  }
  if (method === 'model/list') respond({ data: [{ id: 'gpt-prueba', model: 'gpt-prueba', displayName: 'gpt-prueba', isDefault: true }] });
  if (method === 'modelProvider/capabilities/read') respond({ imageGeneration: true });
  if (method === 'thread/start') {
    image = params.developerInstructions.includes('Generate a single image');
    respond({ cwd: process.cwd(), model: 'gpt-prueba', modelProvider: 'openai', approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false },
      instructionSources: paired ? [] : ['AGENTS.md'], thread: { id: 'hilo', ephemeral: params.ephemeral } });
  }
  if (method === 'turn/start') {
    note({ sent: home, text: params.input[0].text });
    respond({ turn: { id: 'turno' } });
    event('item/completed', { item: image ? { type: 'imageGeneration', id: '1', status: 'completed', result: '${image}' } : { type: 'agentMessage', id: '1', text: 'Listo.' } });
    event('turn/completed', { turn: { id: 'turno', status: 'completed' } });
  }
});`;
}
