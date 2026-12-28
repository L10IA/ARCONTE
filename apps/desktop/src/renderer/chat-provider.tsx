import { clients, type ChatClient } from './chat-session-model.ts';
import { ModelChoice, ModelPicker } from './ui/model-identity.tsx';

export type DirectClient = ChatClient | 'antigravity' | 'gemini';

export function ChatProvider({ client, studio, disabled, onChange, describedBy }: {
  describedBy?: string;
  client: DirectClient; studio?: boolean; disabled: boolean; onChange: (next: DirectClient) => void;
}) {
  return <ModelPicker aria-label="Cliente del chat" aria-describedby={describedBy} data-testid="chat-provider" value={client} disabled={disabled}
    onChange={event => onChange(event.currentTarget.value as DirectClient)}>
    {Object.entries(clients).map(([value, name]) => <ModelChoice key={value} value={value}>{name}</ModelChoice>)}
    {!studio && <optgroup label="Sesión de Antigravity">
      <ModelChoice value="antigravity">Antigravity</ModelChoice>
      <ModelChoice value="gemini">Gemini · Antigravity</ModelChoice>
    </optgroup>}
  </ModelPicker>;
}
