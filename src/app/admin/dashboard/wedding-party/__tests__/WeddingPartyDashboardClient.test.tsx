import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DEFAULT_CONFIRM_DISCARD_MESSAGE } from '@/components/ui/Dialog';
import type { WeddingPartyMemberDTO } from '@/features/wedding-party';
import { useAdminWeddingParty } from '@/hooks/admin/useAdminWeddingParty';
import WeddingPartyDashboardPage from '../WeddingPartyDashboardClient';

jest.mock('@/hooks/admin/useAdminWeddingParty');

const mockConfirm = jest.fn<Promise<boolean>, [string]>();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    confirm: mockConfirm,
    addToast: jest.fn(),
  }),
}));

const mockCaptureFocusTarget = jest.fn();
jest.mock('@/hooks/useFocusSuccessor', () => ({
  useFocusSuccessor: () => ({
    containerRef: { current: null },
    captureFocusTarget: mockCaptureFocusTarget,
  }),
}));

interface MockPreviewProps {
  children: React.ReactNode;
  draftData: Array<{ id: string; name: string; order: number }>;
  entityId?: string;
  onRestore?: () => void;
}

let latestPreviewProps: Omit<MockPreviewProps, 'children'> = {
  draftData: [],
  entityId: undefined,
  onRestore: undefined,
};

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({ children, draftData, entityId, onRestore }: MockPreviewProps) => {
    latestPreviewProps = { draftData, entityId, onRestore };
    return <div data-testid="admin-preview-layout">{children}</div>;
  },
}));

const mockUseAdminWeddingParty = useAdminWeddingParty as jest.MockedFunction<
  typeof useAdminWeddingParty
>;

function makeMember(
  overrides: Partial<WeddingPartyMemberDTO> & Pick<WeddingPartyMemberDTO, 'id' | 'name' | 'order'>
): WeddingPartyMemberDTO {
  return {
    role: 'Maid of Honor',
    bio: 'Bio',
    side: 'BRIDE',
    link: '',
    isSample: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('WeddingPartyDashboardClient draft lifecycle & preview synchronization', () => {
  const mockFetchAll = jest.fn();
  const mockCreate = jest.fn();
  const mockUpdate = jest.fn();
  const mockRemove = jest.fn();
  const mockReorder = jest.fn();

  let currentMembers: WeddingPartyMemberDTO[];

  function syncHookMock() {
    mockUseAdminWeddingParty.mockReturnValue({
      data: currentMembers,
      totalCount: currentMembers.length,
      paginationMeta: null,
      isLoading: false,
      isError: false,
      error: null,
      fetchAll: mockFetchAll,
      create: mockCreate,
      update: mockUpdate,
      remove: mockRemove,
      updateBatch: jest.fn(),
      removeBatch: jest.fn(),
      reorder: mockReorder,
      isReordering: false,
      toggleVisibility: jest.fn(),
      optimisticItems: [],
    } as unknown as ReturnType<typeof useAdminWeddingParty>);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
    mockCreate.mockResolvedValue({});
    mockUpdate.mockResolvedValue({});
    mockRemove.mockResolvedValue({});
    mockReorder.mockResolvedValue(undefined);

    currentMembers = [
      makeMember({ id: 'member-1', name: 'Alice', role: 'Maid of Honor', order: 0 }),
      makeMember({ id: 'member-2', name: 'Bob', role: 'Best Man', order: 1 }),
    ];
    syncHookMock();

    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { partner1Name: 'Maya', partner2Name: 'Liam' },
      }),
    } as Response);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('syncs live preview while editing and restores server data on confirmed cancel', async () => {
    render(<WeddingPartyDashboardPage />);

    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Alice', 'Bob']);

    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Alice' }));
    expect(latestPreviewProps.entityId).toBe('member-1');

    const nameInput = screen.getByDisplayValue('Alice');
    fireEvent.change(nameInput, { target: { value: 'Alice Draft' } });
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Alice Draft', 'Bob']);

    // Declining cancel keeps draft and form open
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Alice Draft')).toBeInTheDocument();
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Alice Draft', 'Bob']);

    // Confirming cancel closes form, clears entityId, and restores saved preview data
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Alice Draft')).not.toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Alice', 'Bob']);
  });

  it('clears draft on save so reordering a previously edited member updates preview order immediately', async () => {
    const { rerender } = render(<WeddingPartyDashboardPage />);

    // Edit and save Alice
    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Alice' }));
    fireEvent.change(screen.getByDisplayValue('Alice'), { target: { value: 'Alice Updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith(
        'member-1',
        expect.objectContaining({ id: 'member-1', name: 'Alice Updated', order: 0 })
      );
    });

    expect(latestPreviewProps.entityId).toBeUndefined();

    // Simulate server returning updated name after save
    currentMembers = [
      makeMember({ id: 'member-1', name: 'Alice Updated', role: 'Maid of Honor', order: 0 }),
      makeMember({ id: 'member-2', name: 'Bob', role: 'Best Man', order: 1 }),
    ];
    syncHookMock();
    rerender(<WeddingPartyDashboardPage />);

    // Reorder Alice down
    fireEvent.click(screen.getByRole('button', { name: /move down alice updated/i }));
    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith(['member-2', 'member-1']);
    });

    // Live-region announcement preserved
    expect(screen.getByRole('status')).toHaveTextContent(
      'Moved Alice Updated down to position 2 of 2'
    );

    // Simulate server returning reordered members with updated order values
    currentMembers = [
      makeMember({ id: 'member-2', name: 'Bob', role: 'Best Man', order: 0 }),
      makeMember({ id: 'member-1', name: 'Alice Updated', role: 'Maid of Honor', order: 1 }),
    ];
    syncHookMock();
    rerender(<WeddingPartyDashboardPage />);

    // Preview immediately reflects updated server order (no stale order: 0 from saved draft)
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Bob', 'Alice Updated']);
    expect(latestPreviewProps.draftData.map((m) => m.order)).toEqual([0, 1]);
  });

  it('closes form, clears draft and entityId, and refetches on version restore', async () => {
    render(<WeddingPartyDashboardPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/admin/settings');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Alice' }));
    fireEvent.change(screen.getByDisplayValue('Alice'), { target: { value: 'Temporary Edit' } });
    expect(latestPreviewProps.entityId).toBe('member-1');
    expect(latestPreviewProps.draftData[0].name).toBe('Temporary Edit');

    act(() => {
      latestPreviewProps.onRestore?.();
    });

    expect(screen.queryByDisplayValue('Temporary Edit')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.draftData.map((m) => m.name)).toEqual(['Alice', 'Bob']);
    expect(mockFetchAll).toHaveBeenCalledTimes(1);
  });

  it('prompts before replacing a dirty draft when clicking Add New Member or Edit on another card', async () => {
    render(<WeddingPartyDashboardPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Alice' }));
    fireEvent.change(screen.getByDisplayValue('Alice'), { target: { value: 'Unsaved Alice' } });

    // Trigger beforeunload while dirty
    const dirtyUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    // Decline switching to Bob -> keeps Alice draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Bob' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Unsaved Alice')).toBeInTheDocument();

    // Confirm switching to Bob -> loads Bob
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit wedding party member: Bob' }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('Bob')).toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBe('member-2');

    // Make Bob dirty, decline Add New Member -> keeps Bob
    fireEvent.change(screen.getByDisplayValue('Bob'), { target: { value: 'Unsaved Bob' } });
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Add New Member' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(3);
    });
    expect(screen.getByDisplayValue('Unsaved Bob')).toBeInTheDocument();

    // Confirm Add New Member -> opens create form
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add New Member' }));
    await waitFor(() => {
      expect(screen.getByText('Create Member')).toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
  });

  it('preserves focus restoration via useFocusSuccessor when deleting a member', async () => {
    render(<WeddingPartyDashboardPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete wedding party member: Alice' }));

    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('member-1');
    });
    expect(mockCaptureFocusTarget).toHaveBeenCalledTimes(1);
  });
});
