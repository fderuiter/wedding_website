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

function isStaticDemoFaqVisible(node: { data?: unknown } | null | undefined): boolean {
  if (!node || typeof node !== 'object') {
    return false;
  }
  const data = node.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return true;
  }
  const record = data as Record<string, unknown>;
  if (record.isPrivate === true || record.visibility === 'private') {
    return false;
  }
  const rawIsVisible = record.isVisible;
  if (typeof rawIsVisible === 'boolean') {
    return rawIsVisible;
  }
  if (typeof rawIsVisible === 'string') {
    return rawIsVisible.trim().toLowerCase() !== 'false';
  }
  return true;
}

function compareStaticDemoFaqNodesByOrder(
  a: { data?: unknown; createdAt?: Date | string | null },
  b: { data?: unknown; createdAt?: Date | string | null },
): number {
  const getOrder = (item: { data?: unknown }): number => {
    const d = item.data;
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      return Infinity;
    }
    const rawOrder = (d as Record<string, unknown>).displayOrder;
    if (typeof rawOrder === 'number' && Number.isFinite(rawOrder)) {
      return rawOrder;
    }
    if (typeof rawOrder === 'string' && rawOrder.trim() !== '') {
      const parsed = Number(rawOrder);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return Infinity;
  };

  const orderA = getOrder(a);
  const orderB = getOrder(b);
  if (orderA !== orderB) {
    return orderA - orderB;
  }
  const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  return (Number.isFinite(timeA) ? timeA : 0) - (Number.isFinite(timeB) ? timeB : 0);
}

async function handleFaqPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  if (req.pathname !== '/api/faqs' || req.method !== 'GET') {
    return null;
  }

  const snapshot = store.getSnapshot();
  const visibleFaqs = snapshot.contentNode
    .filter((node) => node.type.toUpperCase() === 'FAQ' && isStaticDemoFaqVisible(node))
    .sort(compareStaticDemoFaqNodesByOrder)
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
