import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import {
  SegmentedTabs,
  SegmentedTabPanel,
  type SegmentedTabItem,
  type SegmentedTabsProps,
  type SegmentedTabPanelProps,
} from '../SegmentedTabs';

expect.extend(toHaveNoViolations);

describe('SegmentedTabs', () => {
  it('renders tablist, tabs, and inline tabpanel with ARIA attributes and zero axe violations', async () => {
    function InlineDemo(props: Partial<SegmentedTabsProps<'snapshots' | 'broadcasts'>>) {
      const [active, setActive] = useState<'snapshots' | 'broadcasts'>('snapshots');
      const tabs: SegmentedTabItem<'snapshots' | 'broadcasts'>[] = [
        {
          value: 'snapshots',
          label: 'Content Snapshots',
          content: <p>Snapshots panel body</p>,
        },
        {
          value: 'broadcasts',
          label: 'Broadcast Delivery Logs',
          content: <p>Broadcasts panel body</p>,
        },
      ];

      return (
        <SegmentedTabs
          idPrefix="history"
          aria-label="History views"
          value={active}
          onChange={setActive}
          tabs={tabs}
          {...props}
        />
      );
    }

    const { container } = render(<InlineDemo />);

    const tablist = screen.getByRole('tablist', { name: 'History views' });
    expect(tablist).toBeInTheDocument();

    const snapshotsTab = screen.getByRole('tab', { name: 'Content Snapshots' });
    const broadcastsTab = screen.getByRole('tab', { name: 'Broadcast Delivery Logs' });
    const panel = screen.getByRole('tabpanel');

    expect(snapshotsTab).toHaveAttribute('id', 'history-tab-snapshots');
    expect(snapshotsTab).toHaveAttribute('aria-selected', 'true');
    expect(snapshotsTab).toHaveAttribute('aria-controls', 'history-panel');
    expect(snapshotsTab).toHaveAttribute('tabIndex', '0');
    expect(snapshotsTab.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(snapshotsTab).toHaveClass('underline');

    expect(broadcastsTab).toHaveAttribute('id', 'history-tab-broadcasts');
    expect(broadcastsTab).toHaveAttribute('aria-selected', 'false');
    expect(broadcastsTab).toHaveAttribute('aria-controls', 'history-panel');
    expect(broadcastsTab).toHaveAttribute('tabIndex', '-1');
    expect(broadcastsTab.querySelector('svg[aria-hidden="true"]')).toBeNull();

    expect(panel).toHaveAttribute('id', 'history-panel');
    expect(panel).toHaveAttribute('aria-labelledby', 'history-tab-snapshots');
    expect(panel).toHaveAttribute('tabIndex', '0');
    expect(screen.getByText('Snapshots panel body')).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('supports roving tabIndex keyboard navigation (ArrowRight, ArrowLeft, ArrowDown, ArrowUp, Home, End)', () => {
    function ThreeTabDemo() {
      const [active, setActive] = useState<'all' | 'redeemed' | 'unused'>('all');
      const panelProps: SegmentedTabPanelProps = {
        id: 'codes-panel',
        tabId: `codes-tab-${active}`,
      };
      return (
        <div>
          <SegmentedTabs
            idPrefix="codes"
            panelId="codes-panel"
            aria-label="Filter codes"
            size="sm"
            value={active}
            onChange={setActive}
            tabs={[
              { value: 'all', label: 'All' },
              { value: 'redeemed', label: 'Redeemed' },
              { value: 'unused', label: 'Unused' },
            ]}
          />
          <SegmentedTabPanel {...panelProps}>
            <div>Panel: {active}</div>
          </SegmentedTabPanel>
        </div>
      );
    }

    render(<ThreeTabDemo />);

    const allTab = screen.getByRole('tab', { name: 'All' });
    const redeemedTab = screen.getByRole('tab', { name: 'Redeemed' });
    const unusedTab = screen.getByRole('tab', { name: 'Unused' });

    allTab.focus();

    // ArrowRight: All -> Redeemed
    fireEvent.keyDown(allTab, { key: 'ArrowRight' });
    expect(redeemedTab).toHaveFocus();
    expect(redeemedTab).toHaveAttribute('aria-selected', 'true');
    expect(redeemedTab).toHaveAttribute('tabIndex', '0');
    expect(allTab).toHaveAttribute('tabIndex', '-1');
    expect(screen.getByText('Panel: redeemed')).toBeInTheDocument();

    // ArrowDown: Redeemed -> Unused
    fireEvent.keyDown(redeemedTab, { key: 'ArrowDown' });
    expect(unusedTab).toHaveFocus();
    expect(unusedTab).toHaveAttribute('aria-selected', 'true');

    // ArrowRight wraps: Unused -> All
    fireEvent.keyDown(unusedTab, { key: 'ArrowRight' });
    expect(allTab).toHaveFocus();
    expect(allTab).toHaveAttribute('aria-selected', 'true');

    // ArrowLeft wraps: All -> Unused
    fireEvent.keyDown(allTab, { key: 'ArrowLeft' });
    expect(unusedTab).toHaveFocus();
    expect(unusedTab).toHaveAttribute('aria-selected', 'true');

    // ArrowUp: Unused -> Redeemed
    fireEvent.keyDown(unusedTab, { key: 'ArrowUp' });
    expect(redeemedTab).toHaveFocus();

    // Home: Redeemed -> All
    fireEvent.keyDown(redeemedTab, { key: 'Home' });
    expect(allTab).toHaveFocus();
    expect(allTab).toHaveAttribute('aria-selected', 'true');

    // End: All -> Unused
    fireEvent.keyDown(allTab, { key: 'End' });
    expect(unusedTab).toHaveFocus();
    expect(unusedTab).toHaveAttribute('aria-selected', 'true');
  });

  it('skips disabled tabs during keyboard navigation and forwards refs', () => {
    const tablistRef = React.createRef<HTMLDivElement>();
    const panelRef = React.createRef<HTMLDivElement>();
    const onChange = jest.fn();

    render(
      <div>
        <SegmentedTabs
          ref={tablistRef}
          idPrefix="skip"
          panelId="skip-panel"
          aria-label="Tabs with disabled option"
          value="first"
          onChange={onChange}
          tabs={[
            { value: 'first', label: 'First' },
            { value: 'second', label: 'Second', disabled: true },
            { value: 'third', label: 'Third' },
          ]}
        />
        <SegmentedTabPanel ref={panelRef} id="skip-panel" tabId="skip-tab-first">
          Body
        </SegmentedTabPanel>
      </div>
    );

    expect(tablistRef.current).toBeInstanceOf(HTMLDivElement);
    expect(panelRef.current).toBeInstanceOf(HTMLDivElement);

    const firstTab = screen.getByRole('tab', { name: 'First' });
    const thirdTab = screen.getByRole('tab', { name: 'Third' });

    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('third');
    expect(thirdTab).toHaveFocus();
  });

  it('renders pills variant with opaque inverse count badges, icons, and data-testid hooks with zero axe violations', async () => {
    function PillsDemo() {
      const [active, setActive] = useState<'curated' | 'guest'>('curated');
      return (
        <div>
          <SegmentedTabs
            variant="pills"
            aria-label="Photo gallery views"
            data-testid="photo-gallery-tabs"
            value={active}
            onChange={setActive}
            tabs={[
              {
                value: 'curated',
                id: 'tab-curated',
                panelId: 'tabpanel-curated',
                'data-testid': 'tab-curated',
                label: 'Curated Album',
                count: 16,
              },
              {
                value: 'guest',
                id: 'tab-guest',
                panelId: 'tabpanel-guest',
                'data-testid': 'tab-guest',
                label: 'Guest Uploads',
                count: 4,
              },
            ]}
          />
          <SegmentedTabPanel id={`tabpanel-${active}`} tabId={`tab-${active}`}>
            <p>Active view: {active}</p>
          </SegmentedTabPanel>
        </div>
      );
    }

    const { container } = render(<PillsDemo />);
    const curatedTab = screen.getByTestId('tab-curated');
    const guestTab = screen.getByTestId('tab-guest');

    expect(screen.getByTestId('photo-gallery-tabs')).toHaveAttribute('role', 'tablist');
    expect(curatedTab).toHaveAttribute('aria-selected', 'true');
    expect(curatedTab).toHaveTextContent('16');
    expect(guestTab).toHaveTextContent('4');

    const activeBadge = curatedTab.querySelector('[data-testid="tab-count-badge"]');
    const inactiveBadge = guestTab.querySelector('[data-testid="tab-count-badge"]');
    expect(activeBadge).toHaveClass('bg-[var(--badge-inverse-bg,#ffffff)]');
    expect(activeBadge).toHaveClass('text-[var(--badge-inverse-text,#991b1b)]');
    expect(inactiveBadge).toHaveClass('bg-stone-200');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('forwards optional onPointerEnter, onMouseEnter, and onFocus intent handlers on individual tabs', () => {
    const onPointerEnter = jest.fn();
    const onMouseEnter = jest.fn();
    const onFocus = jest.fn();
    const onChange = jest.fn();

    render(
      <SegmentedTabs
        aria-label="Gallery views"
        value="curated"
        onChange={onChange}
        tabs={[
          { value: 'curated', label: 'Curated Album', 'data-testid': 'tab-curated' },
          {
            value: 'guest',
            label: 'Guest Uploads',
            'data-testid': 'tab-guest',
            onPointerEnter,
            onMouseEnter,
            onFocus,
          },
        ]}
      />
    );

    const guestTab = screen.getByTestId('tab-guest');
    fireEvent.pointerEnter(guestTab);
    fireEvent.mouseEnter(guestTab);
    fireEvent.focus(guestTab);

    expect(onPointerEnter).toHaveBeenCalledTimes(1);
    expect(onMouseEnter).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('supports stretch layout, icon: null, and showActiveIcon={false} without rendering default check icon', async () => {
    function StretchDemo() {
      const [active, setActive] = useState<'code' | 'name'>('code');
      return (
        <div>
          <SegmentedTabs<'code' | 'name'>
            aria-label="Sign-in method"
            layout="stretch"
            showActiveIcon={false}
            value={active}
            onChange={setActive}
            tabs={[
              { value: 'code', id: 'stretch-tab-code', panelId: 'stretch-panel-code', label: 'Passcode / Code' },
              { value: 'name', id: 'stretch-tab-name', panelId: 'stretch-panel-name', label: 'Find by Name' },
            ]}
          />
          <SegmentedTabPanel id={`stretch-panel-${active}`} tabId={`stretch-tab-${active}`}>
            <p>Active mode: {active}</p>
          </SegmentedTabPanel>
        </div>
      );
    }

    const { container, rerender } = render(<StretchDemo />);
    const tablist = screen.getByRole('tablist', { name: 'Sign-in method' });
    const codeTab = screen.getByRole('tab', { name: 'Passcode / Code' });
    const nameTab = screen.getByRole('tab', { name: 'Find by Name' });

    expect(tablist).toHaveClass('grid', 'grid-flow-col', 'auto-cols-fr', 'w-full');
    expect(codeTab).toHaveAttribute('tabIndex', '0');
    expect(nameTab).toHaveAttribute('tabIndex', '-1');
    expect(codeTab.querySelector('svg')).toBeNull();

    codeTab.focus();
    fireEvent.keyDown(codeTab, { key: 'ArrowRight' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');
    expect(nameTab).toHaveAttribute('tabIndex', '0');
    expect(codeTab).toHaveAttribute('tabIndex', '-1');
    expect(nameTab.querySelector('svg')).toBeNull();

    expect(await axe(container)).toHaveNoViolations();

    // Per-tab icon: null suppresses the default check icon even on standard segmented variant
    rerender(
      <SegmentedTabs
        aria-label="Per-tab icon suppression"
        value="a"
        onChange={jest.fn()}
        tabs={[
          { value: 'a', label: 'Alpha', icon: null },
          { value: 'b', label: 'Beta', icon: null },
        ]}
      />
    );
    expect(screen.getByRole('tab', { name: 'Alpha' }).querySelector('svg')).toBeNull();
  });

  it('renders underline and outline variants without default active check icons and passes jest-axe', async () => {
    function VariantDemo({ variant }: { variant: 'underline' | 'outline' }) {
      const [active, setActive] = useState<'first' | 'second'>('first');
      return (
        <div>
          <SegmentedTabs<'first' | 'second'>
            aria-label={`${variant} tabs`}
            variant={variant}
            layout={variant === 'underline' ? 'stretch' : 'auto'}
            value={active}
            onChange={setActive}
            tabs={[
              { value: 'first', id: `${variant}-tab-first`, panelId: `${variant}-panel-first`, label: 'First' },
              { value: 'second', id: `${variant}-tab-second`, panelId: `${variant}-panel-second`, label: 'Second' },
            ]}
          />
          <SegmentedTabPanel id={`${variant}-panel-${active}`} tabId={`${variant}-tab-${active}`}>
            <p>{variant}: {active}</p>
          </SegmentedTabPanel>
        </div>
      );
    }

    const { container, rerender } = render(<VariantDemo variant="underline" />);
    const underlineList = screen.getByRole('tablist', { name: 'underline tabs' });
    const firstUnderline = screen.getByRole('tab', { name: 'First' });
    const secondUnderline = screen.getByRole('tab', { name: 'Second' });

    expect(underlineList).toHaveClass('flex', 'w-full', 'border-b');
    expect(firstUnderline).toHaveClass('flex-1', 'border-b-2', 'border-primary');
    expect(firstUnderline).toHaveAttribute('tabIndex', '0');
    expect(secondUnderline).toHaveAttribute('tabIndex', '-1');
    expect(firstUnderline.querySelector('svg')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<VariantDemo variant="outline" />);
    const outlineList = screen.getByRole('tablist', { name: 'outline tabs' });
    const firstOutline = screen.getByRole('tab', { name: 'First' });
    const secondOutline = screen.getByRole('tab', { name: 'Second' });

    expect(outlineList).toHaveClass('flex', 'flex-wrap', 'border-b');
    expect(firstOutline).toHaveClass('bg-gray-900', 'text-white', 'border-gray-900');
    expect(firstOutline).toHaveAttribute('tabIndex', '0');
    expect(secondOutline).toHaveAttribute('tabIndex', '-1');
    expect(firstOutline.querySelector('svg')).toBeNull();

    firstOutline.focus();
    fireEvent.keyDown(firstOutline, { key: 'End' });
    expect(secondOutline).toHaveFocus();
    expect(secondOutline).toHaveAttribute('aria-selected', 'true');
    expect(secondOutline).toHaveAttribute('tabIndex', '0');
    expect(firstOutline).toHaveAttribute('tabIndex', '-1');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports per-tab style, tabListClassName, custom variant, and active={false} on SegmentedTabPanel with zero axe violations', async () => {
    function CustomPanelDemo({ showTabs }: { showTabs: boolean }) {
      const [active, setActive] = useState<'alpha' | 'beta'>('alpha');
      return (
        <div>
          {showTabs && (
            <SegmentedTabs
              variant="custom"
              aria-label="Custom styled tabs"
              panelId="custom-shared-panel"
              tabListClassName="flex gap-2 custom-tablist"
              value={active}
              onChange={setActive}
              tabs={[
                {
                  value: 'alpha',
                  id: 'custom-tab-alpha',
                  label: 'Alpha',
                  style: { backgroundColor: 'rgb(10, 20, 30)', color: 'rgb(255, 255, 255)' },
                  className: 'custom-tab-btn',
                },
                {
                  value: 'beta',
                  id: 'custom-tab-beta',
                  label: 'Beta',
                  style: { backgroundColor: 'rgb(240, 240, 240)', color: 'rgb(17, 17, 17)' },
                  className: 'custom-tab-btn',
                },
              ]}
            />
          )}
          <SegmentedTabPanel
            id="custom-shared-panel"
            tabId={`custom-tab-${active}`}
            active={showTabs}
            data-testid="custom-shared-panel"
          >
            <p>Active content: {active}</p>
          </SegmentedTabPanel>
        </div>
      );
    }

    const { container, rerender } = render(<CustomPanelDemo showTabs={true} />);

    const tablist = screen.getByRole('tablist', { name: 'Custom styled tabs' });
    expect(tablist).toHaveClass('flex', 'gap-2', 'custom-tablist');
    expect(tablist).not.toHaveClass('bg-gray-100');

    const alphaTab = screen.getByRole('tab', { name: 'Alpha' });
    const betaTab = screen.getByRole('tab', { name: 'Beta' });
    expect(alphaTab).toHaveStyle({ backgroundColor: 'rgb(10, 20, 30)', color: 'rgb(255, 255, 255)' });
    expect(alphaTab).toHaveClass('custom-tab-btn');
    expect(alphaTab).toHaveAttribute('aria-controls', 'custom-shared-panel');
    expect(betaTab).toHaveAttribute('aria-controls', 'custom-shared-panel');

    const activePanel = screen.getByTestId('custom-shared-panel');
    expect(activePanel).toHaveAttribute('role', 'tabpanel');
    expect(activePanel).toHaveAttribute('aria-labelledby', 'custom-tab-alpha');
    expect(activePanel).toHaveAttribute('tabIndex', '0');
    expect(await axe(container)).toHaveNoViolations();

    // When active={false}, SegmentedTabPanel renders a plain div without tabpanel semantics or tabIndex
    rerender(<CustomPanelDemo showTabs={false} />);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();

    const plainPanel = screen.getByTestId('custom-shared-panel');
    expect(plainPanel).toHaveAttribute('id', 'custom-shared-panel');
    expect(plainPanel).not.toHaveAttribute('role');
    expect(plainPanel).not.toHaveAttribute('aria-labelledby');
    expect(plainPanel).not.toHaveAttribute('tabIndex');
    expect(await axe(container)).toHaveNoViolations();
  });
});
