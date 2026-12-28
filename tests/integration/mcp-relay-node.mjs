// Doble en Node de ArconteMcp.exe: mismo contrato (variables, saludo y copia de bytes),
// para probar los puentes en cualquier sistema sin compilar C.
import { connect } from 'node:net';

const { ARCONTE_MCP_PORT: port, ARCONTE_MCP_TOKEN: token } = process.env;
if (process.argv.length > 2 || !/^\d{1,5}$/.test(port ?? '') || !/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) {
  process.exit(1);
}
const socket = connect({ host: '127.0.0.1', port: Number(port), allowHalfOpen: true });
socket.on('error', () => process.exit(1));
socket.write(`GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: arconte-mcp\r\n` +
  `Authorization: Bearer ${token}\r\n\r\n`);
let greeting = Buffer.alloc(0);
socket.on('data', function greet(chunk) {
  greeting = Buffer.concat([greeting, chunk]);
  const end = greeting.indexOf('\r\n\r\n');
  if (end < 0) return;
  if (!greeting.subarray(0, end).toString('latin1').startsWith('HTTP/1.1 101 ')) process.exit(1);
  socket.off('data', greet);
  process.stdout.write(greeting.subarray(end + 4));
  socket.pipe(process.stdout, { end: false });
  process.stdin.pipe(socket);
});
socket.on('end', () => process.exit(greeting.includes('\r\n\r\n') ? 0 : 1));
