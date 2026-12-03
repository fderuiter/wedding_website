import type { DemoRouteContext } from './http';
import { handleDemoBroadcastWorkflowRoutes } from './adminWorkflow/broadcastWorkflowRoutes';
import { handleDemoInvitationWorkflowRoutes } from './adminWorkflow/invitationWorkflowRoutes';
import { handleDemoMaintenanceWorkflowRoutes } from './adminWorkflow/maintenanceWorkflowRoutes';
import { handleDemoSeatingWorkflowRoutes } from './adminWorkflow/seatingWorkflowRoutes';
import { handleDemoSetupAndSettingsRoutes } from './adminWorkflow/setupAndSettingsRoutes';

type DemoWorkflowHandler = (ctx: DemoRouteContext) => Promise<Response | null>;

const DEMO_ADMIN_WORKFLOW_HANDLERS: readonly DemoWorkflowHandler[] = [
  handleDemoSetupAndSettingsRoutes,
  handleDemoInvitationWorkflowRoutes,
  handleDemoBroadcastWorkflowRoutes,
  handleDemoSeatingWorkflowRoutes,
  handleDemoMaintenanceWorkflowRoutes,
];

export async function handleAdminWorkflowRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  for (const handler of DEMO_ADMIN_WORKFLOW_HANDLERS) {
    const response = await handler(ctx);
    if (response) {
      return response;
    }
  }
  return null;
}
