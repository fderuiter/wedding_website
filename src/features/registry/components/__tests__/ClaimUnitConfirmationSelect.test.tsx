import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ClaimUnitConfirmationSelect } from '../ClaimUnitConfirmationSelect';

expect.extend(toHaveNoViolations);

describe('ClaimUnitConfirmationSelect', () => {
  it('returns null when reservedUnitCount is 1 or less', () => {
    const { container } = render(
      <ClaimUnitConfirmationSelect
        id="single-unit"
        reservedUnitCount={1}
        unitPrice={75}
        value={1}
        onChange={jest.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders labeled unit options, dynamic release helper text, and fires onChange', async () => {
    const handleChange = jest.fn();
    const { container, rerender } = render(
      <ClaimUnitConfirmationSelect
        id="plates-units"
        reservedUnitCount={4}
        unitPrice={75}
        value={4}
        onChange={handleChange}
      />
    );

    const select = screen.getByLabelText('Units to Confirm');
    expect(select).toHaveAttribute('id', 'plates-units');
    expect(select).toHaveAttribute('aria-describedby', 'plates-units-helper');
    expect(select).toHaveValue('4');

    expect(screen.getByTestId('claim-units-helper-text')).toHaveTextContent(
      'All 4 reserved units will be confirmed.'
    );
    expect(screen.getByRole('option', { name: '4 of 4 reserved units ($300.00)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '2 of 4 reserved units ($150.00)' })).toBeInTheDocument();

    fireEvent.change(select, { target: { value: '2' } });
    expect(handleChange).toHaveBeenCalledWith(2);

    rerender(
      <ClaimUnitConfirmationSelect
        id="plates-units"
        reservedUnitCount={4}
        unitPrice={75}
        value={2}
        onChange={handleChange}
      />
    );
    expect(screen.getByTestId('claim-units-helper-text')).toHaveTextContent(
      'Release remaining 2 units ($150.00) back to the registry.'
    );

    rerender(
      <ClaimUnitConfirmationSelect
        id="plates-units"
        reservedUnitCount={4}
        unitPrice={75}
        value={3}
        onChange={handleChange}
      />
    );
    expect(screen.getByTestId('claim-units-helper-text')).toHaveTextContent(
      'Release remaining 1 unit ($75.00) back to the registry.'
    );

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
