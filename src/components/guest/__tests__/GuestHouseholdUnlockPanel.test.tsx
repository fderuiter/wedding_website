import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ThemeProvider } from '@/components/ThemeProvider';
import {
  DemoContext,
  type DemoContextValue,
} from '@/components/demo/DemoContext';
import {
  ARCHETYPE_PRESETS,
  type ArchetypeId,
} from '@/lib/sampleData/archetypes';
import {
  GuestHouseholdUnlockPanel,
  type GuestHouseholdUnlockPanelProps,
} from '../GuestHouseholdUnlockPanel';

expect.extend(toHaveNoViolations);

function buildDemoContextValue(
  overrides: Partial<DemoContextValue> = {}
): DemoContextValue {
  const archetype: ArchetypeId = overrides.archetype ?? 'classic';
  const presetGuests = ARCHETYPE_PRESETS[archetype].guests.map((guest) => ({
    id: guest.id,
    code: guest.code,
    guestName: guest.guestName,
    householdName: guest.householdName ?? null,
  })) as DemoContextValue['activeDataset']['guests'];

  return {
    isDemoMode: true,
    persona: 'guest',
    archetype,
    themePreset: 'classic',
    isToolbarCollapsed: true,
    setupAuthenticated: false,
    configOverrides: {},
    activeModules: [],
    activeDataset: {
      guests: presetGuests,
    } as DemoContextValue['activeDataset'],
    shippingAddress: {
      recipientName: '',
      addressLine1: '',
      addressLine2: '',
      city: '',
      state: '',
      zip: '',
      country: '',
      phone: '',
      deliveryNotes: '',
    },
    resetCounter: 0,
    setPersona: jest.fn(),
    setArchetype: jest.fn(),
    setThemePreset: jest.fn(),
    setToolbarCollapsed: jest.fn(),
    setSetupAuthenticated: jest.fn(),
    updateConfigOverrides: jest.fn(),
    applySampleSelection: jest.fn(),
    validateInviteCode: jest.fn().mockReturnValue(null),
    resetDemo: jest.fn(),
    ...overrides,
  };
}

function buildProps(
  overrides: Partial<GuestHouseholdUnlockPanelProps> = {}
): GuestHouseholdUnlockPanelProps {
  return {
    variant: 'card',
    heading: 'Unlock Your Household',
    description: 'Find your household by full name or enter your invitation code.',
    submitLabel: 'Access RSVP',
    code: '',
    onCodeChange: jest.fn(),
    error: null,
    status: 'idle',
    codeGuidance: null,
    sessionType: 'none',
    hasPasscodeSession: false,
    isValidating: false,
    onValidateCode: jest.fn(),
    onLookupByName: jest.fn().mockResolvedValue({ ok: true }),
    onClearAuthError: jest.fn(),
    onRetry: jest.fn(),
    ...overrides,
  };
}

describe('GuestHouseholdUnlockPanel SegmentedTabs accessibility', () => {
  it('supports ArrowRight, ArrowDown, ArrowLeft, ArrowUp, Home, and End navigation with roving tabIndex and passes jest-axe', async () => {
    const onClearAuthError = jest.fn();
    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
        <GuestHouseholdUnlockPanel {...buildProps({ onClearAuthError })} />
      </ThemeProvider>
    );

    const tablist = screen.getByRole('tablist', { name: 'Household lookup method' });
    expect(tablist).toBeInTheDocument();

    const nameTab = screen.getByRole('tab', { name: 'Find by Name' });
    const codeTab = screen.getByRole('tab', { name: 'Enter Invite Code' });

    expect(nameTab).toHaveAttribute('id', 'tab-find-by-name');
    expect(nameTab).toHaveAttribute('aria-controls', 'panel-find-by-name');
    expect(nameTab).toHaveAttribute('aria-selected', 'true');
    expect(nameTab).toHaveAttribute('tabIndex', '0');

    expect(codeTab).toHaveAttribute('id', 'tab-enter-code');
    expect(codeTab).toHaveAttribute('aria-controls', 'panel-enter-code');
    expect(codeTab).toHaveAttribute('aria-selected', 'false');
    expect(codeTab).toHaveAttribute('tabIndex', '-1');

    const namePanel = screen.getByRole('tabpanel');
    expect(namePanel).toHaveAttribute('id', 'panel-find-by-name');
    expect(namePanel).toHaveAttribute('aria-labelledby', 'tab-find-by-name');

    nameTab.focus();

    fireEvent.keyDown(nameTab, { key: 'ArrowRight' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');
    expect(codeTab).toHaveAttribute('tabIndex', '0');
    expect(nameTab).toHaveAttribute('tabIndex', '-1');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-enter-code');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'tab-enter-code');
    expect(onClearAuthError).toHaveBeenCalled();

    fireEvent.keyDown(codeTab, { key: 'ArrowLeft' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');
    expect(nameTab).toHaveAttribute('tabIndex', '0');
    expect(codeTab).toHaveAttribute('tabIndex', '-1');

    fireEvent.keyDown(nameTab, { key: 'ArrowDown' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(codeTab, { key: 'ArrowUp' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(nameTab, { key: 'End' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(codeTab, { key: 'Home' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('omits tablist, role="tabpanel", and aria-labelledby when canUseNameLookup is false', async () => {
    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'CODE_ONLY' }}>
        <GuestHouseholdUnlockPanel {...buildProps()} />
      </ThemeProvider>
    );

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();

    const codePanel = container.querySelector('#panel-enter-code');
    expect(codePanel).toBeInTheDocument();
    expect(codePanel).not.toHaveAttribute('role');
    expect(codePanel).not.toHaveAttribute('aria-labelledby');

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('GuestHouseholdUnlockPanel demo sample household chips', () => {
  it('renders zero demo chips and keeps e.g. LOVE2026 placeholder outside DemoProvider or when isDemoMode is false', () => {
    const { rerender } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
        <GuestHouseholdUnlockPanel {...buildProps()} />
      </ThemeProvider>
    );

    expect(screen.getByLabelText('Invitation Code')).toHaveAttribute(
      'placeholder',
      'e.g. LOVE2026'
    );
    expect(screen.queryByTestId('guest-demo-sample-households')).not.toBeInTheDocument();
    expect(screen.queryByText(/Quick Demo Access/i)).not.toBeInTheDocument();

    rerender(
      <DemoContext.Provider value={buildDemoContextValue({ isDemoMode: false })}>
        <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
          <GuestHouseholdUnlockPanel {...buildProps()} />
        </ThemeProvider>
      </DemoContext.Provider>
    );

    expect(screen.getByLabelText('Invitation Code')).toHaveAttribute(
      'placeholder',
      'e.g. LOVE2026'
    );
    expect(screen.queryByTestId('guest-demo-sample-households')).not.toBeInTheDocument();
  });

  it('shows dynamic archetype placeholder and up to three sample chips and updates across archetypes', async () => {
    const cases: Array<{
      archetype: ArchetypeId;
      expectedPlaceholder: string;
      expectedCodes: string[];
    }> = [
      {
        archetype: 'classic',
        expectedPlaceholder: 'e.g. SMITH2026',
        expectedCodes: ['SMITH2026', 'JOHNSON2026', 'DAVID2026'],
      },
      {
        archetype: 'destination',
        expectedPlaceholder: 'e.g. RODRIGUEZ2026',
        expectedCodes: ['RODRIGUEZ2026', 'TAYLOR2026', 'JORDAN2026'],
      },
      {
        archetype: 'romantic',
        expectedPlaceholder: 'e.g. GRANDPARENTS2026',
        expectedCodes: ['GRANDPARENTS2026', 'BENNETT2026', 'ABBOTT2026'],
      },
    ];

    const { container, rerender } = render(
      <DemoContext.Provider value={buildDemoContextValue({ archetype: 'classic' })}>
        <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
          <GuestHouseholdUnlockPanel {...buildProps()} />
        </ThemeProvider>
      </DemoContext.Provider>
    );

    for (const testCase of cases) {
      rerender(
        <DemoContext.Provider
          value={buildDemoContextValue({ archetype: testCase.archetype })}
        >
          <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
            <GuestHouseholdUnlockPanel {...buildProps()} />
          </ThemeProvider>
        </DemoContext.Provider>
      );

      expect(screen.getByLabelText('Invitation Code')).toHaveAttribute(
        'placeholder',
        testCase.expectedPlaceholder
      );

      const chipContainer = screen.getByTestId('guest-demo-sample-households');
      const chips = chipContainer.querySelectorAll('button');
      expect(chips).toHaveLength(3);
      for (const expectedCode of testCase.expectedCodes) {
        expect(
          screen.getByTestId(`demo-sample-household-${expectedCode}`)
        ).toBeInTheDocument();
      }
    }

    expect(await axe(container)).toHaveNoViolations();
  });

  it('clears prior auth error, fills code, and invokes onValidateCode with explicit code on chip click', () => {
    const onClearAuthError = jest.fn();
    const onCodeChange = jest.fn();
    const onValidateCode = jest.fn();

    render(
      <DemoContext.Provider value={buildDemoContextValue({ archetype: 'classic' })}>
        <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
          <GuestHouseholdUnlockPanel
            {...buildProps({
              error: 'Invalid invitation code.',
              onClearAuthError,
              onCodeChange,
              onValidateCode,
            })}
          />
        </ThemeProvider>
      </DemoContext.Provider>
    );

    const smithChip = screen.getByTestId('demo-sample-household-SMITH2026');
    expect(smithChip).toHaveAccessibleName(
      'Unlock sample household: Smith Family · SMITH2026'
    );
    fireEvent.click(smithChip);

    expect(onClearAuthError).toHaveBeenCalledTimes(1);
    expect(onCodeChange).toHaveBeenCalledWith('SMITH2026');
    expect(onValidateCode).toHaveBeenCalledWith(undefined, 'SMITH2026');
  });

  it('disables all sample household chips while validation is in flight', () => {
    const onValidateCode = jest.fn();

    render(
      <DemoContext.Provider value={buildDemoContextValue({ archetype: 'classic' })}>
        <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
          <GuestHouseholdUnlockPanel
            {...buildProps({
              isValidating: true,
              status: 'validating',
              onValidateCode,
            })}
          />
        </ThemeProvider>
      </DemoContext.Provider>
    );

    const chipContainer = screen.getByTestId('guest-demo-sample-households');
    const chips = chipContainer.querySelectorAll('button');
    expect(chips).toHaveLength(3);
    chips.forEach((chip) => {
      expect(chip).toBeDisabled();
      fireEvent.click(chip);
    });
    expect(onValidateCode).not.toHaveBeenCalled();
  });
});
