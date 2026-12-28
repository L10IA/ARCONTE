import type { KeyboardEvent } from 'react';

export const composerKeys = 'Enter para enviar · Ctrl + Enter para un salto de línea';

/** Only the message field can request its existing form action. Other text areas
 * (sources, plan edits, forms) keep native editing and never submit here. */
export function composerKey(event: KeyboardEvent<HTMLTextAreaElement>, ready: boolean) {
  const field = event.currentTarget;
  if (event.key !== 'Enter' || event.defaultPrevented || event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 || event.altKey || event.metaKey || field.disabled || field.readOnly) return;
  if (event.shiftKey && !event.ctrlKey) return; // Native multiline editing.
  event.preventDefault();
  if (event.repeat) return;
  if (event.ctrlKey) {
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (field.maxLength >= 0 && field.value.length - (end - start) >= field.maxLength) return;
    field.setRangeText('\n', start, end, 'end');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }));
    return;
  }
  if (ready) field.form?.requestSubmit();
}
