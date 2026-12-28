import type { ComponentPropsWithoutRef } from 'react';
import { ActionIcon } from './icons.tsx';
import './decision-button.css';

type Decision = 'allow' | 'deny' | 'neutral';

export function DecisionButton({ decision, children, className = '', ...props }:
  ComponentPropsWithoutRef<'button'> & { decision: Decision }) {
  return <button type="button" {...props} className={'button decision-button ' + className} data-decision={decision}>
    {decision !== 'neutral' && <ActionIcon name={decision === 'allow' ? 'check' : 'close'} size={18} />}
    <span>{children}</span>
  </button>;
}
