import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientCause, clientProblem, signInNeeded } from '../../packages/contracts/src/client-problem.ts';

test('Un cliente sin sesión se dice con su nombre, en español y en inglés, y ofrece conectarse', () => {
  for (const detail of [
    'Claude Code requiere una sesión activa de suscripción claude.ai antes de ejecutar.',
    'Se requiere una sesión de suscripción claude.ai verificada en Claude Code.',
    'Claude Code requires an active claude.ai subscription session before running.',
    'Claude Code requiere iniciar sesión con la cuenta configurada antes de ejecutar.',
    'Invalid API key · Please run /login', 'Authentication required',
  ]) {
    const message = clientProblem('claude-code', detail, false);
    assert.equal(message, 'Inicia sesión en Claude Code y vuelve a intentarlo. Tu mensaje no se envió.', detail);
    assert.equal(signInNeeded(message), 'claude-code');
  }
});

test('Cada causa tiene su frase y el detalle del cliente nunca se muestra', () => {
  const secret = 'C:\\Users\\alguien\\privado.txt sk-123';
  const cases: [string, string][] = [
    ['quota', 'Codex alcanzó un límite de uso de la cuenta. Intenta de nuevo cuando se renueve. '],
    ['model', 'El modelo configurado en Codex no es compatible con tu cuenta ChatGPT. '],
    ['moved', 'La cuenta activa de Codex cambió antes del envío. '],
    ['missing', 'No se encontró Codex CLI local para el equipo. '],
    ['slow', 'Codex tardó demasiado en responder. '],
    ['network', 'getaddrinfo ENOTFOUND api '],
  ];
  for (const [cause, detail] of cases) {
    assert.equal(clientCause(detail), cause);
    const message = clientProblem('codex', detail + secret, false)!;
    assert.match(message, /Codex/);
    assert.doesNotMatch(message, /privado|sk-123/);
    assert.equal(signInNeeded(message), undefined);
  }
});

test('Lo que no tiene causa conocida, o pudo llegar a contestarse, no se inventa', () => {
  assert.equal(clientProblem('codex', 'Se guardó la respuesta hasta el límite de longitud.', true), undefined);
  assert.equal(clientProblem('codex', 'Codex tardó demasiado en responder.', true), undefined);
  assert.equal(clientProblem('codex', 'algo raro', false), undefined);
  assert.equal(clientProblem('codex', 'usage limit reached', true), 'Codex alcanzó el límite de uso de tu cuenta. Espera a que se renueve o elige otro cliente.');
});
