import { PolicyBrokerPanel } from './governance/policy.tsx';
import { ContinuityBackupPanel } from './governance/continuity.tsx';
import { ArconteHubPanel } from './governance/arconte-hub.tsx';
import { PowerAndAlertsPanel, ShutdownDrainPanel } from './governance/power.tsx';

export { PolicyBrokerPanel, ContinuityBackupPanel, ArconteHubPanel, PowerAndAlertsPanel, ShutdownDrainPanel };
export { errorText, usePanelFeedback } from './governance/panel-feedback.ts';

export function GovernancePanel({
  tab,
  active,
  labSimulatorsEnabled = true,
}: {
  tab: string;
  active: boolean;
  labSimulatorsEnabled?: boolean;
}) {
  switch (tab) {
    case 'policy':
      return <PolicyBrokerPanel active={active} />;
    case 'continuity':
      return <ContinuityBackupPanel active={active} />;
    case 'arcontehub':
      return <ArconteHubPanel active={active} />;
    case 'power':
      return <PowerAndAlertsPanel active={active} labSimulatorsEnabled={labSimulatorsEnabled} />;
    default:
      return null;
  }
}
