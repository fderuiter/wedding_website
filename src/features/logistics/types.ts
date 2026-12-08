import { ContentNodeDTO } from '../content/schemas';

export interface GetLogisticsNodesOptions {
  includePublicSubEvents?: boolean;
}

export interface GuestHelpFaqItem {
  id: string;
  question: string;
  answer: string;
  category: string | null;
  isVisible: boolean;
  displayOrder: number;
}

export interface ILogisticsRepository {
  getLogisticsNodes(options?: GetLogisticsNodesOptions): Promise<ContentNodeDTO[]>;
  getVisibleFaqs?(): Promise<Extract<ContentNodeDTO, { type: 'FAQ' }>[]>;
  hasVisibleFaqs?(): Promise<boolean>;
  getVisibleGuestHelpFaqs?(): Promise<GuestHelpFaqItem[]>;
}
