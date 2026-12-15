import { registerDialog } from '../../ui/dialogs';
import { registerPanel } from '../../ui/panels';
import { LithoDialog } from './LithoDialog';
import { LithoPanel } from './LithoPanel';

registerDialog(LithoDialog);
registerPanel({ tab: 'create', title: 'Lithophane maker', order: 8, Component: LithoPanel });
