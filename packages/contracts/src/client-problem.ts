import type { LiveProvider } from './live-chat.ts';

/**
 * Qué impidió responder a un cliente, dicho con frases propias.
 *
 * El detalle del cliente puede llevar rutas, cuentas o texto del mensaje: solo sirve para saber la causa y nunca se muestra.
 */

export type ClientCause = 'account' | 'quota' | 'model' | 'missing' | 'slow' | 'network' | 'moved';

export const clientTitles: Record<LiveProvider, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
export const clientProviders = Object.keys(clientTitles) as LiveProvider[];

/** En orden: un límite de uso también puede hablar de la cuenta. Los textos llegan en español, en inglés o del propio cliente. */
const causes: [ClientCause, RegExp][] = [
  ['quota', /RESOURCE_EXHAUSTED|\bquota\b|\bcuota\b|l[ií]mite de uso|(?:usage|rate|session|weekly|spending).?limit|limit reached|out of (?:tokens|credits|(?:extra )?usage)/i],
  ['model', /model_not_found|modelo (?:configurado|elegido)|not supported when using Codex|\bmodel\b.{0,80}(?:not (?:exist|found|available|supported)|access)|lista de modelos|devolvió modelos/i],
  ['moved', /(?:cuenta|account)\b.{0,60}\b(?:cambió|changed)|(?:cambió|changed)\b.{0,20}\b(?:cuenta|account)/i],
  ['account', /iniciar? sesión|sesión activa|sesión de suscripción|verificar la suscripción|unauthori[sz]ed|unauthenticated|not (?:logged|signed) in|(?:sign|log).?in\b|\blogin\b|authenticat|active .{0,40}session|\b401\b/i],
  ['missing', /no se encontró|ejecutable local|not installed|couldn't find|could not find|\bENOENT\b/i],
  ['slow', /tardó demasiado|tiempo de espera|timed? ?out|took too long/i],
  ['network', /\b(?:ENOTFOUND|ECONN\w+|EAI_AGAIN|ETIMEDOUT)\b|network|fetch failed|sin conexión/i],
];

export const clientCause = (detail: string): ClientCause | undefined => causes.find(([, test]) => test.test(detail))?.[0];

/** El mismo texto en todas las pantallas: con él, la página sabe que puede ofrecer el botón de conectar. */
export const signInMessage = (provider: LiveProvider) => `Inicia sesión en ${clientTitles[provider]} y vuelve a intentarlo.`;

/** `sent`: el mensaje ya había salido hacia el cliente. Sin causa conocida devuelve `undefined`. */
export function clientProblem(provider: LiveProvider, detail: string, sent: boolean): string | undefined {
  const name = clientTitles[provider], cause = clientCause(detail);
  // Con el mensaje ya enviado, una espera agotada no dice si el cliente llegó a contestar.
  if (!cause || sent && (cause === 'slow' || cause === 'missing')) return undefined;
  const text: Record<ClientCause, string> = {
    account: signInMessage(provider),
    quota: `${name} alcanzó el límite de uso de tu cuenta. Espera a que se renueve o elige otro cliente.`,
    model: `Tu cuenta de ${name} no admite el modelo elegido. Elige otro modelo.`,
    missing: `No encontramos ${name} en este equipo. Instálalo y vuelve a intentarlo.`,
    slow: `${name} tardó demasiado en responder. Vuelve a intentarlo.`,
    network: `${name} no pudo conectarse a internet. Revisa la conexión y vuelve a intentarlo.`,
    moved: `Cambió la cuenta de ${name}. Vuelve a enviar el mensaje para confirmar la nueva.`,
  };
  return sent ? text[cause] : text[cause] + ' ' + 'Tu mensaje no se envió.';
}

/** El cliente al que hay que conectarse para arreglar este aviso. */
export const signInNeeded = (message?: string): LiveProvider | undefined =>
  message ? clientProviders.find(provider => message.includes(signInMessage(provider))) : undefined;
