import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ThemeProvider } from '@/components/ThemeProvider';
import {
  GuestHouseholdUnlockPanel,
  type GuestHouseholdUnlockPanelProps,
} from '../GuestHouseholdUnlockPanel';

expect.extend(toHaveNoViolations);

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
