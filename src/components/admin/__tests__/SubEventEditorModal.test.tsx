import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { ThemeProvider } from '@/components/ThemeProvider';
import {
  SubEventEditorModal,
  SubEventDeleteConfirmModal,
  type EditableSubEvent,
} from '../SubEventEditorModal';

const sampleEvents: EditableSubEvent[] = [
  {
    id: 'se-1',
    title: 'Rehearsal Dinner',
    description: 'Wedding party dinner',
    startTime: '2026-09-18T18:00:00.000Z',
    endTime: '2026-09-18T21:00:00.000Z',
    locationName: 'Grand Ballroom',
    category: 'Dining',
    isPrivate: true,
  },
];

describe('SubEventEditorModal & SubEventDeleteConfirmModal', () => {
  it('passes automated jest-axe accessibility checks in edit mode with existing events list', async () => {
    const { baseElement } = render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={sampleEvents[0]}
          existingSubEvents={sampleEvents}
          onSelectEdit={jest.fn()}
          onRequestDelete={jest.fn()}
          onSave={jest.fn().mockResolvedValue({})}
        />
      </ToastProvider>
    );

    expect(screen.getByRole('dialog', { name: 'Edit Sub-Event' })).toBeInTheDocument();
    const results = await axe(baseElement);
    expect(results).toHaveNoViolations();
  });

  it('switches cleanly from edit mode back to create mode via onSelectEdit(null)', () => {
    const onSelectEdit = jest.fn();

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={sampleEvents[0]}
          existingSubEvents={sampleEvents}
          onSelectEdit={onSelectEdit}
          onSave={jest.fn().mockResolvedValue({})}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Switch to Create New' }));
    expect(onSelectEdit).toHaveBeenCalledWith(null);
  });

  it('passes automated jest-axe accessibility checks on SubEventDeleteConfirmModal and keeps dialog open on error', async () => {
    const onConfirm = jest
      .fn()
      .mockRejectedValueOnce(new Error('Network failure'))
      .mockResolvedValueOnce({});
    const onClose = jest.fn();

    const { baseElement } = render(
      <SubEventDeleteConfirmModal
        subEvent={sampleEvents[0]}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByRole('alertdialog', { name: 'Delete Sub-Event' })).toBeInTheDocument();
    const results = await axe(baseElement);
    expect(results).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Sub-Event' }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Sub-Event' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('guards dirty modal dismissal and dirty sub-event switching with ToastProvider.confirm', async () => {
    const onClose = jest.fn();
    const onSelectEdit = jest.fn();

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={onClose}
          editingEvent={sampleEvents[0]}
          existingSubEvents={sampleEvents}
          onSelectEdit={onSelectEdit}
          onSave={jest.fn().mockResolvedValue({})}
        />
      </ToastProvider>
    );

    const titleInput = screen.getByLabelText(/Title \*/i) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Updated Rehearsal Dinner' } });

    // Switching to Create New while dirty prompts first
    fireEvent.click(screen.getByRole('button', { name: '+ Switch to Create New' }));
    const switchAlert = await screen.findByRole('alertdialog');
    expect(onSelectEdit).not.toHaveBeenCalled();

    // Cancel keeps unsaved edit
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Cancel' }).find((btn) => switchAlert.contains(btn))!
    );
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(titleInput.value).toBe('Updated Rehearsal Dinner');
    expect(onSelectEdit).not.toHaveBeenCalled();

    // Escape on dirty modal prompts; confirming closes
    fireEvent.keyDown(document, { key: 'Escape' });
    await screen.findByRole('alertdialog');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('marks modal dirty when adding meal options or custom questions so Escape triggers confirmation', async () => {
    const onClose = jest.fn();

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={onClose}
          editingEvent={sampleEvents[0]}
          existingSubEvents={sampleEvents}
          onSelectEdit={jest.fn()}
          onSave={jest.fn().mockResolvedValue({})}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add Meal Option' }));
    fireEvent.keyDown(document, { key: 'Escape' });

    await screen.findByRole('alertdialog');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('allows creating, reordering, editing, and deleting meal options and custom questions and passes jest-axe', async () => {
    const onSave = jest.fn().mockResolvedValue({});

    const { baseElement } = render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={sampleEvents[0]}
          onSave={onSave}
        />
      </ToastProvider>
    );

    // Add two meal options
    fireEvent.click(screen.getByRole('button', { name: '+ Add Meal Option' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add Meal Option' }));

    const mealNameInputs = screen.getAllByLabelText('Entrée Name *');
    expect(mealNameInputs).toHaveLength(2);
    fireEvent.change(mealNameInputs[0], { target: { value: 'Herb-Crusted Salmon' } });
    fireEvent.change(mealNameInputs[1], { target: { value: 'Truffle Gnocchi' } });

    // Toggle gluten-free on first meal option
    const row0 = screen.getByTestId('meal-option-row-0');
    const gfCheckbox = row0.querySelector('input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(gfCheckbox);

    // Reorder second meal option up so Truffle Gnocchi becomes #1
    fireEvent.click(screen.getByRole('button', { name: 'Move meal option Truffle Gnocchi up' }));
    const reorderedInputs = screen.getAllByLabelText('Entrée Name *') as HTMLInputElement[];
    expect(reorderedInputs[0].value).toBe('Truffle Gnocchi');
    expect(reorderedInputs[1].value).toBe('Herb-Crusted Salmon');

    // Add a third meal option and remove it
    fireEvent.click(screen.getByRole('button', { name: '+ Add Meal Option' }));
    expect(screen.getAllByLabelText('Entrée Name *')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Remove meal option #3' }));
    expect(screen.getAllByLabelText('Entrée Name *')).toHaveLength(2);

    // Add two custom RSVP questions (choice + text)
    fireEvent.click(screen.getByRole('button', { name: '+ Add Question' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add Question' }));

    const promptInputs = screen.getAllByLabelText('Question Prompt *');
    fireEvent.change(promptInputs[0], { target: { value: 'Song request' } });
    fireEvent.change(promptInputs[1], { target: { value: 'Will you ride the shuttle?' } });

    const typeSelects = screen.getAllByLabelText('Response Type');
    fireEvent.change(typeSelects[1], { target: { value: 'choice' } });

    const requiredCheckboxes = screen.getAllByLabelText('Required for attending guests');
    fireEvent.click(requiredCheckboxes[1]);

    fireEvent.change(screen.getByLabelText('Question 2 choice 1'), {
      target: { value: 'Yes, round-trip' },
    });
    fireEvent.change(screen.getByLabelText('Question 2 choice 2'), {
      target: { value: 'No, driving' },
    });

    // Reorder shuttle question up
    fireEvent.click(
      screen.getByRole('button', { name: 'Move question Will you ride the shuttle? up' })
    );

    // Verify zero WCAG violations with populated meal options and choice questions
    const axeResults = await axe(baseElement);
    expect(axeResults).toHaveNoViolations();

    // Save changes
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    const savedPayload = onSave.mock.calls[0][0];
    expect(savedPayload.mealOptions).toHaveLength(2);
    expect(savedPayload.mealOptions[0].label).toBe('Truffle Gnocchi');
    expect(savedPayload.mealOptions[1]).toMatchObject({
      label: 'Herb-Crusted Salmon',
      dietaryTags: ['gluten-free'],
    });
    expect(savedPayload.customQuestions).toHaveLength(2);
    expect(savedPayload.customQuestions[0]).toMatchObject({
      prompt: 'Will you ride the shuttle?',
      type: 'choice',
      required: true,
      options: ['Yes, round-trip', 'No, driving'],
    });
    expect(savedPayload.customQuestions[1]).toMatchObject({
      prompt: 'Song request',
      type: 'text',
      required: false,
      options: [],
    });
  }, 15000);

  it('hydrates and saves datetime-local inputs in AppConfig venue timezone regardless of browser timezone', async () => {
    const onSave = jest.fn().mockResolvedValue({});
    render(
      <ThemeProvider config={{ timezone: 'America/Los_Angeles' } as any}>
        <ToastProvider>
          <SubEventEditorModal
            isOpen={true}
            onClose={jest.fn()}
            editingEvent={{
              id: 'se-tz',
              title: 'Sunset Ceremony',
              // 2026-08-15T23:00:00.000Z is 16:00 PDT in America/Los_Angeles
              startTime: '2026-08-15T23:00:00.000Z',
              endTime: '2026-08-16T00:00:00.000Z',
              isPrivate: false,
            }}
            onSave={onSave}
          />
        </ToastProvider>
      </ThemeProvider>
    );

    const startInput = screen.getByLabelText(/Start Time/i) as HTMLInputElement;
    expect(startInput.value).toBe('2026-08-15T16:00');

    // Change to 17:30 PDT -> 2026-08-16T00:30:00.000Z
    fireEvent.change(startInput, { target: { value: '2026-08-15T17:30' } });
    fireEvent.change(screen.getByLabelText(/End Time/i), { target: { value: '2026-08-15T19:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0][0].startTime).toBe('2026-08-16T00:30:00.000Z');
    expect(onSave.mock.calls[0][0].endTime).toBe('2026-08-16T02:00:00.000Z');
  });

  it('emits choiceRenames in edit mode when renaming existing multiple-choice options', async () => {
    const onSave = jest.fn().mockResolvedValue({});
    const eventWithChoices: EditableSubEvent = {
      ...sampleEvents[0],
      customQuestions: [
        {
          id: 'q-shuttle',
          prompt: 'Shuttle preference',
          type: 'choice',
          required: true,
          options: ['Yes, round-trip', 'No, driving'],
        },
      ],
    };

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={eventWithChoices}
          onSave={onSave}
        />
      </ToastProvider>
    );

    fireEvent.change(screen.getByLabelText('Question 1 choice 1'), {
      target: { value: 'Yes, hotel shuttle' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    const savedPayload = onSave.mock.calls[0][0];
    expect(savedPayload.customQuestions[0].options).toEqual(['Yes, hotel shuttle', 'No, driving']);
    expect(savedPayload.choiceRenames).toEqual({
      'q-shuttle': {
        'Yes, round-trip': 'Yes, hotel shuttle',
      },
    });
  });

  it('exposes Street Address (SubEvent.location) input and includes it in onSave payload', async () => {
    const onSave = jest.fn().mockResolvedValue({});

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={{ ...sampleEvents[0], location: '500 Lake Shore Dr, Chicago, IL' }}
          onSave={onSave}
        />
      </ToastProvider>
    );

    const streetInput = screen.getByLabelText('Street Address') as HTMLInputElement;
    expect(streetInput.value).toBe('500 Lake Shore Dr, Chicago, IL');

    fireEvent.change(streetInput, {
      target: { value: '600 E Grand Ave, Chicago, IL 60611' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    expect(onSave.mock.calls[0][0]).toMatchObject({
      locationName: 'Grand Ballroom',
      location: '600 E Grand Ave, Chicago, IL 60611',
    });
  });

  it('populates Attire / Dress Code via quick-select preset chips, supports custom input, and passes jest-axe', async () => {
    const onSave = jest.fn().mockResolvedValue({});

    const { baseElement } = render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={null}
          timezone="America/Chicago"
          weddingDate="2026-09-19T22:00:00.000Z"
          onSave={onSave}
        />
      </ToastProvider>
    );

    expect(screen.getByTestId('sub-event-timezone-note')).toHaveTextContent(
      'Times use venue timezone (America/Chicago). Untimed calendar invites default to Sep 19, 2026.'
    );

    fireEvent.change(screen.getByLabelText(/Title \*/i), {
      target: { value: 'Evening Gala' },
    });

    const blackTieChip = screen.getByRole('button', { name: 'Black Tie Optional' });
    expect(blackTieChip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(blackTieChip);
    expect(blackTieChip).toHaveAttribute('aria-pressed', 'true');
    const attireInput = screen.getByLabelText('Attire / Dress Code') as HTMLInputElement;
    expect(attireInput.value).toBe('Black Tie Optional');

    const cocktailChip = screen.getByRole('button', { name: 'Cocktail Attire' });
    fireEvent.click(cocktailChip);
    expect(cocktailChip).toHaveAttribute('aria-pressed', 'true');
    expect(blackTieChip).toHaveAttribute('aria-pressed', 'false');
    expect(attireInput.value).toBe('Cocktail Attire');

    expect(await axe(baseElement)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Create Sub-Event' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0][0]).toMatchObject({
      title: 'Evening Gala',
      attireRules: 'Cocktail Attire',
    });
  });

  it('sends empty string attireRules in edit mode when clearing an existing dress code', async () => {
    const onSave = jest.fn().mockResolvedValue({});

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={{ ...sampleEvents[0], attireRules: 'Black Tie Optional' }}
          onSave={onSave}
        />
      </ToastProvider>
    );

    const attireInput = screen.getByLabelText('Attire / Dress Code') as HTMLInputElement;
    expect(attireInput.value).toBe('Black Tie Optional');

    fireEvent.change(attireInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave.mock.calls[0][0].attireRules).toBe('');
  });
});
