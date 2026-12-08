import {
  ILogisticsRepository,
  type GetLogisticsNodesOptions,
  type GuestHelpFaqItem,
} from './types';
import { logisticsRepository } from './repository';
import { compareFaqNodesByOrder, isFaqNodeVisible, type ContentNodeDTO } from '../content/schemas';

export class LogisticsService {
  constructor(private readonly repo: ILogisticsRepository) {}

  async getHomepageLogistics(options?: GetLogisticsNodesOptions): Promise<ContentNodeDTO[]> {
    return options === undefined
      ? await this.repo.getLogisticsNodes()
      : await this.repo.getLogisticsNodes(options);
  }

  async getVisibleFaqs(): Promise<Extract<ContentNodeDTO, { type: 'FAQ' }>[]> {
    if (typeof this.repo.getVisibleFaqs === 'function') {
      return await this.repo.getVisibleFaqs();
    }
    const nodes = await this.repo.getLogisticsNodes();
    return nodes
      .filter(
        (n): n is Extract<ContentNodeDTO, { type: 'FAQ' }> =>
          n.type === 'FAQ' && isFaqNodeVisible(n)
      )
      .sort(compareFaqNodesByOrder);
  }

  async hasVisibleFaqs(): Promise<boolean> {
    if (typeof this.repo.hasVisibleFaqs === 'function') {
      return await this.repo.hasVisibleFaqs();
    }
    const faqs = await this.getVisibleFaqs();
    return faqs.length > 0;
  }

  async getVisibleGuestHelpFaqs(): Promise<GuestHelpFaqItem[]> {
    if (typeof this.repo.getVisibleGuestHelpFaqs === 'function') {
      return await this.repo.getVisibleGuestHelpFaqs();
    }
    const faqs = await this.getVisibleFaqs();
    return faqs.map((node, index) => {
      const data = node.data as Record<string, unknown>;
      return {
        id: node.id,
        question: typeof data.question === 'string' ? data.question : '',
        answer: typeof data.answer === 'string' ? data.answer : '',
        category: typeof data.category === 'string' ? data.category : null,
        isVisible: true,
        displayOrder:
          typeof data.displayOrder === 'number' && Number.isFinite(data.displayOrder)
            ? data.displayOrder
            : index,
      };
    });
  }
}

export const logisticsService = new LogisticsService(logisticsRepository);
