import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import { createContext, memo, useContext, useMemo, type ComponentPropsWithoutRef } from 'react';
import remarkGfm from 'remark-gfm';
import type { AcpOutput } from '../../../../packages/contracts/src/acp-workspace.ts';
import { parseConversationForm } from '../../../../packages/contracts/src/conversation-form.ts';
import { ConversationCode } from './conversation-code.tsx';
import { ConversationForm, type FormContext } from './conversation-form.tsx';
import { ActionIcon } from './ui/icons.tsx';
import { OriginalMessage } from './ui/code-review.tsx';

interface MessageContextValue { outputs: AcpOutput[]; open: (path: string) => void; disabled: boolean; formContext?: FormContext; onReply?: () => void; end?: number }
const MessageContext = createContext<MessageContextValue | null>(null);
const outputFor = (outputs: AcpOutput[], url: string | undefined) => outputs.find(output => url === output.fileUrl || url === output.relativePath.replaceAll('\\', '/') || url === encodeURI(output.relativePath.replaceAll('\\', '/')));
// Stable types preserve focus, validation, dialogs and scroll positions across polling.
function CodeFence({ node }: ExtraProps) {
  const { formContext } = useContext(MessageContext)!;
  const element = node?.children.find(child => child.type === 'element' && child.tagName === 'code');
  if (!element || element.type !== 'element') return null;
  // remark adds one end-of-line to the code node. Keep blank lines belonging to the fenced content.
  const source = element.children.filter(child => child.type === 'text').map(child => child.value).join('').replace(/\n$/, '');
  const language = String(element.properties.className ?? '').match(/language-([\w+#.-]+)/)?.[1] ?? '';
  const parsed = language === 'arconte-form' ? parseConversationForm(source) : null;
  const form = parsed && formContext?.forms.find(f => f.id === parsed.id);
  return form && formContext ? <ConversationForm form={form} context={formContext} />
    : <ConversationCode code={source} language={language} streaming={formContext?.streaming} />;
}
function FileLink({ href, children }: ComponentPropsWithoutRef<'a'>) {
  const { outputs, open, disabled } = useContext(MessageContext)!;
  const output = outputFor(outputs, href);
  return output ? <button className="acp-file-link" type="button" disabled={disabled} onClick={() => open(output.relativePath)} title={`Abrir ${output.relativePath}`}>{children}</button>
    : <span>{children}{href && <span className="acp-note"> ({href})</span>}</span>;
}
// Solo destacar una pregunta final que sea un párrafo de texto independiente.
// No interpretar ejemplos de código, enlaces ni citas como opciones del agente.
function Paragraph({ node, children }: ComponentPropsWithoutRef<'p'> & ExtraProps) {
  const { onReply, end } = useContext(MessageContext)!;
  const only = node?.children.length === 1 ? node.children[0] : undefined;
  if (!onReply || !node?.position || node.position.end.offset !== end || node.position.start.column !== 1 ||
      only?.type !== 'text' || !/^¿[^\n]{1,400}\?$/.test(only.value)) return <p>{children}</p>;
  return <section className="model-followup" aria-label="Pregunta del agente">
    <div className="form-intro">
      <div className="question-source"><ActionIcon name="chat" size={18} />Pregunta del agente</div>
      <h3>{children}</h3>
    </div>
    <button type="button" className="button" onClick={() => onReply()}><ActionIcon name="rename" />Responder</button>
  </section>;
}
const components: Components = {
  p: Paragraph,
  pre: CodeFence, a: FileLink,
  img: ({ alt }) => <span>{alt ? `[Imagen: ${alt}]` : '[Imagen]'}</span>,
  h1: ({ children }) => <h3>{children}</h3>, h2: ({ children }) => <h3>{children}</h3>,
  table: ({ children }) => <div className="acp-table-scroll" tabIndex={0} role="region" aria-label="Tabla de la respuesta"><table>{children}</table></div>,
};
const plugins = [remarkGfm];
export const AgentMarkdown = memo(function AgentMarkdown({ text, outputs, open, disabled, formContext, hideSource, onReply }: MessageContextValue & { text: string; hideSource?: boolean }) {
  const context = useMemo(() => ({ outputs, open, disabled, formContext, onReply, end: text.trimEnd().length }), [outputs, open, disabled, formContext, onReply, text]);
  return <MessageContext.Provider value={context}><div className="acp-markdown"><Markdown remarkPlugins={plugins} skipHtml
    urlTransform={url => outputFor(outputs, url) || url.startsWith('file:///') ? url : defaultUrlTransform(url)}
    components={components}>{text}</Markdown>{!hideSource && <OriginalMessage text={text} />}</div></MessageContext.Provider>;
});
