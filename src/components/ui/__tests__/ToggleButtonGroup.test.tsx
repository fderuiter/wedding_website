import React, { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import {
  ToggleButtonGroup,
  type ToggleButtonGroupProps,
  type ToggleButtonOption,
} from '../ToggleButtonGroup';
import { FormGroup, FormMessage } from '../forms';

expect.extend(toHaveNoViolations);

describe('ToggleButtonGroup', () => {
  const rsvpOptions: ToggleButtonOption<'attending' | 'declined' | 'pending'>[] = [
    { value: 'attending', label: 'Attending' },
    { value: 'declined', label: 'Declined' },
    { value: 'pending', label: 'Pending' },
  ];

  function ControlledRadioGroup(
    props: Partial<ToggleButtonGroupProps<'attending' | 'declined' | 'pending'>> & {
      initialValue?: 'attending' | 'declined' | 'pending';
    }
  ) {
    const [val, setVal] = useState<'attending' | 'declined' | 'pending'>(
      props.initialValue ?? 'attending'
    );
    return (
      <div>
        <span id="rsvp-label">Your RSVP for Ceremony</span>
        <ToggleButtonGroup
          mode="radiogroup"
          aria-labelledby="rsvp-label"
          value={val}
          onChange={setVal}
          options={props.options ?? rsvpOptions}
        />
      </div>
    );
  }

  it('renders radiogroup mode with aria-labelledby, radio roles, aria-checked, and non-color check icon', async () => {
    const { container } = render(<ControlledRadioGroup />);

    const group = screen.getByRole('radiogroup', { name: 'Your RSVP for Ceremony' });
    expect(group).toBeInTheDocument();

    const attending = screen.getByRole('radio', { name: 'Attending' });
    const declined = screen.getByRole('radio', { name: 'Declined' });
    const pending = screen.getByRole('radio', { name: 'Pending' });

    expect(attending).toHaveAttribute('aria-checked', 'true');
    expect(declined).toHaveAttribute('aria-checked', 'false');
    expect(pending).toHaveAttribute('aria-checked', 'false');

    // Active radio renders non-color SVG checkmark indicator and ring class
    expect(attending.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(declined.querySelector('svg[aria-hidden="true"]')).toBeNull();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('supports roving tabIndex and Arrow, Home, and End navigation in radiogroup mode', () => {
    render(<ControlledRadioGroup />);

    const attending = screen.getByRole('radio', { name: 'Attending' });
    const declined = screen.getByRole('radio', { name: 'Declined' });
    const pending = screen.getByRole('radio', { name: 'Pending' });

    expect(attending).toHaveAttribute('tabIndex', '0');
    expect(declined).toHaveAttribute('tabIndex', '-1');
    expect(pending).toHaveAttribute('tabIndex', '-1');

    attending.focus();

    // ArrowRight -> Declined
    fireEvent.keyDown(attending, { key: 'ArrowRight' });
    expect(declined).toHaveFocus();
    expect(declined).toHaveAttribute('aria-checked', 'true');
    expect(declined).toHaveAttribute('tabIndex', '0');
    expect(attending).toHaveAttribute('tabIndex', '-1');

    // ArrowDown -> Pending
    fireEvent.keyDown(declined, { key: 'ArrowDown' });
    expect(pending).toHaveFocus();
    expect(pending).toHaveAttribute('aria-checked', 'true');

    // ArrowRight wraps -> Attending
    fireEvent.keyDown(pending, { key: 'ArrowRight' });
    expect(attending).toHaveFocus();
    expect(attending).toHaveAttribute('aria-checked', 'true');

    // ArrowLeft wraps -> Pending
    fireEvent.keyDown(attending, { key: 'ArrowLeft' });
    expect(pending).toHaveFocus();
    expect(pending).toHaveAttribute('aria-checked', 'true');

    // ArrowUp -> Declined
    fireEvent.keyDown(pending, { key: 'ArrowUp' });
    expect(declined).toHaveFocus();
    expect(declined).toHaveAttribute('aria-checked', 'true');

    // Home -> Attending
    fireEvent.keyDown(declined, { key: 'Home' });
    expect(attending).toHaveFocus();
    expect(attending).toHaveAttribute('aria-checked', 'true');

    // End -> Pending
    fireEvent.keyDown(attending, { key: 'End' });
    expect(pending).toHaveFocus();
    expect(pending).toHaveAttribute('aria-checked', 'true');
  });

  it('skips disabled options during keyboard navigation', () => {
    render(
      <ControlledRadioGroup
        options={[
          { value: 'attending', label: 'Attending' },
          { value: 'declined', label: 'Declined', disabled: true },
          { value: 'pending', label: 'Pending' },
        ]}
      />
    );

    const attending = screen.getByRole('radio', { name: 'Attending' });
    const declined = screen.getByRole('radio', { name: 'Declined' });
    const pending = screen.getByRole('radio', { name: 'Pending' });

    expect(declined).toBeDisabled();
    attending.focus();
    fireEvent.keyDown(attending, { key: 'ArrowRight' });
    expect(pending).toHaveFocus();
    expect(pending).toHaveAttribute('aria-checked', 'true');
  });

  it('renders group mode with aria-pressed states, roving tabIndex, and multi-select support', async () => {
    function MultiToggleDemo() {
      const [selected, setSelected] = useState<string[]>(['vip']);
      return (
        <ToggleButtonGroup
          mode="group"
          multiple
          aria-label="Filter by party tags"
          value={selected}
          onChange={setSelected}
          options={[
            { value: 'vip', label: '#VIP' },
            { value: 'family', label: '#Family' },
            { value: 'bridal', label: '#Bridal' },
          ]}
        />
      );
    }

    const { container } = render(<MultiToggleDemo />);
    const group = screen.getByRole('group', { name: 'Filter by party tags' });
    expect(group).toBeInTheDocument();

    const vipBtn = screen.getByRole('button', { name: '#VIP' });
    const familyBtn = screen.getByRole('button', { name: '#Family' });
    const bridalBtn = screen.getByRole('button', { name: '#Bridal' });

    expect(vipBtn).toHaveAttribute('aria-pressed', 'true');
    expect(familyBtn).toHaveAttribute('aria-pressed', 'false');
    expect(bridalBtn).toHaveAttribute('aria-pressed', 'false');

    // Arrow navigation moves roving focus without unintentionally toggling pressed state
    vipBtn.focus();
    fireEvent.keyDown(vipBtn, { key: 'ArrowRight' });
    expect(familyBtn).toHaveFocus();
    expect(familyBtn).toHaveAttribute('tabIndex', '0');
    expect(familyBtn).toHaveAttribute('aria-pressed', 'false');

    // Clicking toggles #Family on while keeping #VIP pressed
    fireEvent.click(familyBtn);
    expect(familyBtn).toHaveAttribute('aria-pressed', 'true');
    expect(vipBtn).toHaveAttribute('aria-pressed', 'true');

    // Clicking #VIP toggles it off
    fireEvent.click(vipBtn);
    expect(vipBtn).toHaveAttribute('aria-pressed', 'false');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('supports card options with descriptions and forwards ref', () => {
    const ref = React.createRef<HTMLDivElement>();
    const onChange = jest.fn();

    render(
      <ToggleButtonGroup
        ref={ref}
        mode="radiogroup"
        aria-label="Starter presets"
        value="classic"
        onChange={onChange}
        options={[
          { value: 'classic', label: 'Classic', description: 'Formal seated dinner' },
          { value: 'modern', label: 'Modern', description: 'Cocktail style' },
        ]}
      />
    );

    expect(ref.current).toBeInstanceOf(HTMLDivElement);
    const classicRadio = screen.getByRole('radio', { name: /Classic/i });
    expect(classicRadio).toHaveClass('border-primary');
    expect(classicRadio.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
  });

  it('busy prop sets aria-disabled="true" and aria-busy="true", preserves focus and roving tabIndex, blocks pointer/Enter/Space/roving keys, and passes jest-axe', async () => {
    const onChange = jest.fn();

    const { container, rerender } = render(
      <div>
        <span id="busy-rsvp-label">Your RSVP</span>
        <ToggleButtonGroup
          mode="radiogroup"
          aria-labelledby="busy-rsvp-label"
          value="attending"
          onChange={onChange}
          busy={false}
          options={rsvpOptions}
        />
      </div>
    );

    const group = screen.getByRole('radiogroup', { name: 'Your RSVP' });
    const attending = screen.getByRole('radio', { name: 'Attending' });
    const declined = screen.getByRole('radio', { name: 'Declined' });
    const pending = screen.getByRole('radio', { name: 'Pending' });

    act(() => {
      attending.focus();
    });
    expect(document.activeElement).toBe(attending);

    rerender(
      <div>
        <span id="busy-rsvp-label">Your RSVP</span>
        <ToggleButtonGroup
          mode="radiogroup"
          aria-labelledby="busy-rsvp-label"
          value="attending"
          onChange={onChange}
          busy
          options={rsvpOptions}
        />
      </div>
    );

    expect(document.activeElement).toBe(attending);
    expect(group).toHaveAttribute('aria-busy', 'true');
    expect(group).toHaveAttribute('aria-disabled', 'true');
    expect(attending).not.toBeDisabled();
    expect(attending).toHaveAttribute('tabIndex', '0');
    expect(attending).toHaveAttribute('aria-busy', 'true');
    expect(attending).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(declined);
    fireEvent.keyDown(attending, { key: 'Enter' });
    fireEvent.keyDown(attending, { key: ' ' });
    fireEvent.keyDown(attending, { key: 'ArrowRight' });
    fireEvent.keyDown(attending, { key: 'ArrowDown' });
    fireEvent.keyDown(attending, { key: 'Home' });
    fireEvent.keyDown(attending, { key: 'End' });

    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(attending);
    expect(declined).toHaveAttribute('tabIndex', '-1');
    expect(pending).toHaveAttribute('tabIndex', '-1');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('links aria-describedby to sibling FormMessage when inside FormGroup, merges custom aria-describedby, and works standalone', async () => {
    const onChange = jest.fn();

    const { container, rerender } = render(
      <FormGroup state="error">
        <ToggleButtonGroup
          mode="radiogroup"
          aria-label="Attendance status"
          aria-invalid={true}
          value={null}
          onChange={onChange}
          options={rsvpOptions}
        />
        <FormMessage>Please select an attendance status.</FormMessage>
      </FormGroup>
    );

    const group = screen.getByRole('radiogroup', { name: 'Attendance status' });
    const message = screen.getByText('Please select an attendance status.');
    expect(message.id).toBeTruthy();
    expect(group).toHaveAttribute('aria-describedby', message.id);
    expect(await axe(container)).toHaveNoViolations();

    // Merges caller-supplied aria-describedby with FormMessage id
    rerender(
      <FormGroup state="error">
        <p id="external-hint">Choose one option.</p>
        <ToggleButtonGroup
          mode="radiogroup"
          aria-label="Attendance status"
          aria-describedby="external-hint"
          aria-invalid={true}
          value={null}
          onChange={onChange}
          options={rsvpOptions}
        />
        <FormMessage>Please select an attendance status.</FormMessage>
      </FormGroup>
    );

    const mergedGroup = screen.getByRole('radiogroup', { name: 'Attendance status' });
    const mergedMessage = screen.getByText('Please select an attendance status.');
    const mergedDescribedBy = mergedGroup.getAttribute('aria-describedby') ?? '';
    expect(mergedDescribedBy.split(/\s+/)).toEqual(
      expect.arrayContaining(['external-hint', mergedMessage.id])
    );

    // Renders standalone outside FormGroup without throwing
    rerender(
      <ToggleButtonGroup
        mode="radiogroup"
        aria-label="Standalone attendance"
        value="attending"
        onChange={onChange}
        options={rsvpOptions}
      />
    );
    const standalone = screen.getByRole('radiogroup', { name: 'Standalone attendance' });
    expect(standalone).not.toHaveAttribute('aria-describedby');
  });

  it('supports manual activation in radiogroup mode when activateOnFocus is false (arrow/Home/End move focus without onChange; Space/Enter commit)', async () => {
    const onChangeSpy = jest.fn();

    function ManualActivationRadioGroup() {
      const [val, setVal] = useState<'attending' | 'declined' | 'pending'>('attending');
      return (
        <div>
          <span id="manual-rsvp-label">Attendance response</span>
          <ToggleButtonGroup
            mode="radiogroup"
            activateOnFocus={false}
            aria-labelledby="manual-rsvp-label"
            value={val}
            onChange={(next) => {
              onChangeSpy(next);
              setVal(next);
            }}
            options={rsvpOptions}
          />
        </div>
      );
    }

    const { container } = render(<ManualActivationRadioGroup />);
    const attending = screen.getByRole('radio', { name: 'Attending' });
    const declined = screen.getByRole('radio', { name: 'Declined' });
    const pending = screen.getByRole('radio', { name: 'Pending' });

    expect(attending).toHaveAttribute('aria-checked', 'true');
    expect(attending).toHaveAttribute('tabIndex', '0');
    expect(declined).toHaveAttribute('tabIndex', '-1');
    expect(pending).toHaveAttribute('tabIndex', '-1');

    act(() => {
      attending.focus();
    });

    // ArrowRight moves focus and roving tabIndex to Declined without invoking onChange
    fireEvent.keyDown(attending, { key: 'ArrowRight' });
    expect(declined).toHaveFocus();
    expect(declined).toHaveAttribute('tabIndex', '0');
    expect(attending).toHaveAttribute('tabIndex', '-1');
    expect(attending).toHaveAttribute('aria-checked', 'true');
    expect(declined).toHaveAttribute('aria-checked', 'false');
    expect(onChangeSpy).not.toHaveBeenCalled();

    // End moves focus and roving tabIndex to Pending without invoking onChange
    fireEvent.keyDown(declined, { key: 'End' });
    expect(pending).toHaveFocus();
    expect(pending).toHaveAttribute('tabIndex', '0');
    expect(declined).toHaveAttribute('tabIndex', '-1');
    expect(onChangeSpy).not.toHaveBeenCalled();

    // ArrowLeft moves focus back to Declined without invoking onChange
    fireEvent.keyDown(pending, { key: 'ArrowLeft' });
    expect(declined).toHaveFocus();
    expect(declined).toHaveAttribute('tabIndex', '0');
    expect(pending).toHaveAttribute('tabIndex', '-1');
    expect(onChangeSpy).not.toHaveBeenCalled();

    // Home moves focus back to Attending without invoking onChange
    fireEvent.keyDown(declined, { key: 'Home' });
    expect(attending).toHaveFocus();
    expect(attending).toHaveAttribute('tabIndex', '0');
    expect(declined).toHaveAttribute('tabIndex', '-1');
    expect(onChangeSpy).not.toHaveBeenCalled();

    // Navigate to Declined and press Space to commit selection
    fireEvent.keyDown(attending, { key: 'ArrowRight' });
    expect(declined).toHaveFocus();
    fireEvent.keyDown(declined, { key: ' ' });
    expect(onChangeSpy).toHaveBeenCalledTimes(1);
    expect(onChangeSpy).toHaveBeenCalledWith('declined');
    expect(declined).toHaveAttribute('aria-checked', 'true');
    expect(attending).toHaveAttribute('aria-checked', 'false');

    // Navigate to Pending and press Enter to commit selection
    fireEvent.keyDown(declined, { key: 'ArrowRight' });
    expect(pending).toHaveFocus();
    expect(onChangeSpy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(pending, { key: 'Enter' });
    expect(onChangeSpy).toHaveBeenCalledTimes(2);
    expect(onChangeSpy).toHaveBeenLastCalledWith('pending');
    expect(pending).toHaveAttribute('aria-checked', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });
});
