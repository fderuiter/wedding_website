import { compareFaqNodesByOrder, isFaqNodeVisible } from '@/features/content';
import { wrapMiddlewareJson } from '../responseHelpers';
import type { NormalizedDemoRequest, StaticDemoStore } from '../types';
import { handleGuestPortalPublicRoutes } from './public/guestPortalHandlers';
import { handlePhotoPublicRoutes } from './public/photoPublicHandlers';
import { handleRsvpPublicRoutes } from './public/rsvpPublicHandlers';
import { handleSchedulePublicRoutes } from './public/schedulePublicHandlers';
import { handleSystemAndAssetPublicRoutes } from './public/systemAndAssetHandlers';

type StaticDemoPublicHandler = (
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
) => Promise<Response | null>;

async function handleFaqPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  if (req.pathname !== '/api/faqs' || req.method !== 'GET') {
    return null;
  }

  const snapshot = store.getSnapshot();
  const visibleFaqs = snapshot.contentNode
    .filter((node) => node.type.toUpperCase() === 'FAQ' && isFaqNodeVisible(node))
    .sort(compareFaqNodesByOrder)
    .map((node, index) => {
      const data =
        node.data && typeof node.data === 'object' && !Array.isArray(node.data)
          ? (node.data as Record<string, unknown>)
          : {};
      const rawOrder = data.displayOrder;
      let displayOrder = index;
      if (typeof rawOrder === 'number' && Number.isFinite(rawOrder)) {
        displayOrder = rawOrder;
      } else if (typeof rawOrder === 'string' && rawOrder.trim() !== '') {
        const parsed = Number(rawOrder);
        if (Number.isFinite(parsed)) {
          displayOrder = parsed;
        }
      }

      return {
        id: node.id,
        question: typeof data.question === 'string' ? data.question : '',
        answer: typeof data.answer === 'string' ? data.answer : '',
        category: typeof data.category === 'string' ? data.category : null,
        isVisible: true,
        displayOrder,
      };
    });

  return wrapMiddlewareJson(visibleFaqs, {
    headers: {
      'Cache-Control': 'private, max-age=300',
      Vary: 'Cookie',
    },
  });
}

const PUBLIC_ROUTE_HANDLERS: readonly StaticDemoPublicHandler[] = [
  handleSystemAndAssetPublicRoutes,
  handleFaqPublicRoutes,
  handleSchedulePublicRoutes,
  handleRsvpPublicRoutes,
  handlePhotoPublicRoutes,
  handleGuestPortalPublicRoutes,
];

export async function handlePublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  for (const handler of PUBLIC_ROUTE_HANDLERS) {
    const response = await handler(req, store);
    if (response) {
      return response;
    }
  }
  return null;
}
