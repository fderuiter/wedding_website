import type {
  CustomRsvpQuestionDTO,
  MealOptionDTO,
} from '@/features/sub-events';
import type { GuestHouseholdMemberItem } from '@/hooks/useGuestAddressPortal';
import type { ScheduleMemberRsvpItem } from '@/hooks/useScheduleRsvpManager';

export interface WorkspaceEventItem {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  category: string;
  locationName: string;
  location: string;
  attireRules: string;
  description: string;
  isPrivate: boolean;
  isReadOnly: boolean;
  mealOptions: MealOptionDTO[];
  customQuestions: CustomRsvpQuestionDTO[];
  userRsvp?: {
    status: 'attending' | 'declined' | 'pending';
    plusOneCount: number;
    dietaryNotes: string;
    mealSelections?: string[];
    customAnswers?: Record<string, string>;
    plusOneNames?: string[];
    memberRsvps?: ScheduleMemberRsvpItem[];
  } | null;
}

export interface PartyMemberDraft {
  id: string;
  role: GuestHouseholdMemberItem['role'];
  fullName: string;
  baselineFullName: string;
  email: string;
  baselineEmail: string;
  phone: string;
  baselinePhone: string;
  dietaryNotes: string;
  baselineDietaryNotes: string;
  tags: string[];
  displayOrder: number;
}

export type PartyDraftEditableField = 'fullName' | 'email' | 'phone' | 'dietaryNotes';

export interface PartyMemberContactErrors {
  email?: string;
  phone?: string;
}

