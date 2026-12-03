import type { NormalizedDemoRequest, StaticDemoStore } from '../types';
import { handleBroadcastWorkflowRoutes } from './adminWorkflow/broadcastWorkflowHandlers';
import { handleInvitationWorkflowRoutes } from './adminWorkflow/invitationWorkflowHandlers';
import { handleMaintenanceWorkflowRoutes } from './adminWorkflow/maintenanceWorkflowHandlers';
import { handleMediaWorkflowRoutes } from './adminWorkflow/mediaWorkflowHandlers';
import { handleSeatingWorkflowRoutes } from './adminWorkflow/seatingWorkflowHandlers';
import { handleSetupAndSettingsWorkflowRoutes } from './adminWorkflow/setupAndSettingsHandlers';
import { handleThankYouWorkflowRoutes } from './adminWorkflow/thankYouWorkflowHandlers';

type StaticDemoWorkflowHandler = (
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
) => Promise<Response | null>;

const ADMIN_WORKFLOW_HANDLERS: readonly StaticDemoWorkflowHandler[] = [
  handleSetupAndSettingsWorkflowRoutes,
  handleMediaWorkflowRoutes,
  handleInvitationWorkflowRoutes,
  handleSeatingWorkflowRoutes,
  handleThankYouWorkflowRoutes,
  handleBroadcastWorkflowRoutes,
  handleMaintenanceWorkflowRoutes,
];

export async function handleAdminWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  for (const handler of ADMIN_WORKFLOW_HANDLERS) {
    const response = await handler(req, store);
    if (response) {
      return response;
    }
  }
  return null;
}
