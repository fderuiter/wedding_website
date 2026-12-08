import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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

  it('renders venue timezone badge, populates location via AddressLookupInput, toggles attire suggestion chips, and blocks endTime without startTime', async () => {
    const onSave = jest.fn().mockResolvedValue({});
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: [
          {
            displayName: 'Chicago Yacht Club, 400 E Monroe St, Chicago, IL 60603',
            name: 'Chicago Yacht Club',
            streetAddress: '400 E Monroe St',
            city: 'Chicago',
            state: 'IL',
            zip: '60603',
            latitude: 41.8807,
            longitude: -87.6152,
          },
        ],
      }),
    }) as any;

    try {
      const { baseElement } = render(
        <ToastProvider>
          <SubEventEditorModal
            isOpen={true}
            onClose={jest.fn()}
            editingEvent={null}
            timezone="America/Chicago"
            onSave={onSave}
          />
        </ToastProvider>
      );

      // Venue timezone badge & accessible linkage
      const tzBadge = screen.getByTestId('sub-event-timezone-badge');
      expect(tzBadge).toHaveTextContent(/Venue Timezone:.*America\/Chicago/i);
      const startInput = screen.getByLabelText(/Start Time \(Optional\)/i) as HTMLInputElement;
      const endInput = screen.getByLabelText(/End Time \(Optional\)/i) as HTMLInputElement;
      expect(startInput.getAttribute('aria-describedby')).toContain(tzBadge.id);
      expect(endInput.getAttribute('aria-describedby')).toContain(tzBadge.id);

      // Setting endTime while startTime is blank shows inline alert and blocks submission
      fireEvent.change(screen.getByLabelText(/Title \*/i), {
        target: { value: 'Farewell Harbor Brunch' },
      });
      fireEvent.change(endInput, { target: { value: '2026-09-20T12:30' } });

      const inlineAlert = screen.getByRole('alert');
      expect(inlineAlert).toHaveTextContent('Start time is required when an end time is provided.');
      expect(startInput).toHaveAttribute('aria-invalid', 'true');
      expect(endInput).toHaveAttribute('aria-invalid', 'true');

      fireEvent.submit(startInput.closest('form')!);
      expect(onSave).not.toHaveBeenCalled();

      // Clear endTime so unscheduled event can be saved cleanly
      fireEvent.change(endInput, { target: { value: '' } });
      expect(inlineAlert).not.toBeInTheDocument();
      expect(within(startInput.closest('form')!).queryByRole('alert')).not.toBeInTheDocument();
      expect(startInput).not.toHaveAttribute('aria-invalid', 'true');
      expect(endInput).not.toHaveAttribute('aria-invalid', 'true');

      // Address lookup combobox populates Location Name and Street Address
      const lookupInput = screen.getByRole('combobox', {
        name: /Search Venue or Street Address/i,
      });
      fireEvent.change(lookupInput, { target: { value: 'Chicago Yacht Club' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lookup' }));

      const option = await screen.findByRole('option');
      fireEvent.click(option);

      expect((screen.getByLabelText('Location Name') as HTMLInputElement).value).toBe(
        'Chicago Yacht Club'
      );
      expect((screen.getByLabelText('Street Address') as HTMLInputElement).value).toBe(
        '400 E Monroe St, Chicago, IL 60603'
      );

      // Dress code input and quick-fill suggestion chips
      const chip = screen.getByRole('button', { name: /Cocktail Attire/i });
      expect(chip).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(chip);
      expect(chip).toHaveAttribute('aria-pressed', 'true');

      const dressCodeInput = screen.getByLabelText(
        /Dress Code \/ Attire \(Optional\)/i
      ) as HTMLInputElement;
      expect(dressCodeInput.value).toBe('Cocktail Attire');

      const axeResults = await axe(baseElement);
      expect(axeResults).toHaveNoViolations();

      fireEvent.click(screen.getByRole('button', { name: 'Create Sub-Event' }));
      await waitFor(() => {
        expect(onSave).toHaveBeenCalledTimes(1);
      });

      expect(onSave.mock.calls[0][0]).toMatchObject({
        title: 'Farewell Harbor Brunch',
        locationName: 'Chicago Yacht Club',
        location: '400 E Monroe St, Chicago, IL 60603',
        attireRules: 'Cocktail Attire',
        startTime: null,
        endTime: null,
      });
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('prompts confirmation Dialog before removing an existing saved question or choice in edit mode', async () => {
    const onSave = jest.fn().mockResolvedValue({});
    const eventWithSavedQuestion: EditableSubEvent = {
      ...sampleEvents[0],
      customQuestions: [
        {
          id: 'q-shuttle',
          prompt: 'Shuttle preference',
          type: 'choice',
          required: false,
          options: ['Yes, 5:30 PM', 'No, driving', 'Need taxi'],
        },
      ],
    };

    render(
      <ToastProvider>
        <SubEventEditorModal
          isOpen={true}
          onClose={jest.fn()}
          editingEvent={eventWithSavedQuestion}
          onSave={onSave}
        />
      </ToastProvider>
    );

    // Clicking Remove choice on an existing choice opens alertdialog warning
    fireEvent.click(screen.getByRole('button', { name: 'Remove choice 3 from question 1' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog).toHaveTextContent(/permanently/i);

    // Cancelling keeps the choice
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Question 1 choice 3')).toBeInTheDocument();

    // Confirming removes the choice
    fireEvent.click(screen.getByRole('button', { name: 'Remove choice 3 from question 1' }));
    const confirmDialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmDialog2).getByRole('button', { name: /Remove/i }));
    expect(screen.queryByLabelText('Question 1 choice 3')).not.toBeInTheDocument();

    // Clicking Remove question on an existing saved question also opens alertdialog
    fireEvent.click(screen.getByRole('button', { name: 'Remove question Shuttle preference' }));
    const questionDialog = await screen.findByRole('alertdialog');
    expect(questionDialog).toHaveTextContent(/Shuttle preference/i);
    fireEvent.click(within(questionDialog).getByRole('button', { name: /Remove/i }));
    expect(screen.queryByLabelText('Question 1 choice 1')).not.toBeInTheDocument();
  });
});
