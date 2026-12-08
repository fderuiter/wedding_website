import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { PriceRangeFilter } from '../PriceRangeFilter';

expect.extend(toHaveNoViolations);

// Helper wrapper to manage state updates like in a real component
const Wrapper = ({ min, max, initial, onChange }: { min: number; max: number; initial: [number, number]; onChange: (val: [number, number]) => void }) => {
  const [value, setValue] = React.useState<[number, number]>(initial);
  const handleChange = (val: [number, number]) => {
    setValue(val);
    onChange(val);
  };
  return <PriceRangeFilter min={min} max={max} value={value} onChange={handleChange} />;
};

describe('PriceRangeFilter', () => {
  it('applies accent-primary styling and composite group accessibility semantics without dangling htmlFor', async () => {
    const { container } = render(
      <PriceRangeFilter min={0} max={100} value={[10, 90]} onChange={jest.fn()} />
    );
    const group = screen.getByRole('group', { name: /Price range: \$10\.00 – \$90\.00/i });
    expect(group).toBeInTheDocument();
    expect(container.querySelector('label[for]')).toBeNull();

    const minSlider = screen.getByLabelText('Minimum price');
    const maxSlider = screen.getByLabelText('Maximum price');
    expect(minSlider).toHaveClass('accent-primary');
    expect(maxSlider).toHaveClass('accent-primary');
    expect(minSlider).toHaveAttribute('aria-valuetext', '$10.00');
    expect(maxSlider).toHaveAttribute('aria-valuetext', '$90.00');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('updates consolidated price range display and aria-valuetext within bounds and calls onChange', () => {
    const handleChange = jest.fn();
    render(<Wrapper min={0} max={100} initial={[10, 90]} onChange={handleChange} />);

    const minSlider = screen.getByLabelText('Minimum price');
    const maxSlider = screen.getByLabelText('Maximum price');

    expect(screen.getByText('Price range: $10.00 – $90.00')).toBeInTheDocument();

    // Adjust min within bounds
    fireEvent.change(minSlider, { target: { value: '20' } });
    expect(screen.getByText('Price range: $20.00 – $90.00')).toBeInTheDocument();
    expect(minSlider).toHaveAttribute('aria-valuetext', '$20.00');
    expect(handleChange).toHaveBeenNthCalledWith(1, [20, 90]);

    // Adjust max within bounds
    fireEvent.change(maxSlider, { target: { value: '80' } });
    expect(screen.getByText('Price range: $20.00 – $80.00')).toBeInTheDocument();
    expect(maxSlider).toHaveAttribute('aria-valuetext', '$80.00');
    expect(handleChange).toHaveBeenNthCalledWith(2, [20, 80]);

    // Attempt to set min above current max - should clamp and show single price
    fireEvent.change(minSlider, { target: { value: '95' } });
    expect(screen.getByText('Price range: $80.00')).toBeInTheDocument();
    expect(minSlider).toHaveAttribute('aria-valuetext', '$80.00');
    expect(handleChange).toHaveBeenNthCalledWith(3, [80, 80]);

    // Attempt to set max below min - should clamp and show single price
    fireEvent.change(maxSlider, { target: { value: '60' } });
    expect(screen.getByText('Price range: $80.00')).toBeInTheDocument();
    expect(maxSlider).toHaveAttribute('aria-valuetext', '$80.00');
    expect(handleChange).toHaveBeenNthCalledWith(4, [80, 80]);
  });

  it('renders visible Min and Max labels and preset buttons that update price bounds', () => {
    const handleChange = jest.fn();
    render(<Wrapper min={0} max={500} initial={[0, 500]} onChange={handleChange} />);

    expect(screen.getByText(/^Min /)).toBeInTheDocument();
    expect(screen.getByText(/^Max /)).toBeInTheDocument();

    const anyBtn = screen.getByRole('button', { name: 'Any' });
    const under50Btn = screen.getByRole('button', { name: 'Under $50' });
    const midBtn = screen.getByRole('button', { name: '$50-$150' });
    const highBtn = screen.getByRole('button', { name: '$150+' });

    expect(anyBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(under50Btn);
    expect(handleChange).toHaveBeenLastCalledWith([0, 50]);
    expect(under50Btn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(midBtn);
    expect(handleChange).toHaveBeenLastCalledWith([50, 150]);
    expect(midBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(highBtn);
    expect(handleChange).toHaveBeenLastCalledWith([150, 500]);
    expect(highBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(anyBtn);
    expect(handleChange).toHaveBeenLastCalledWith([0, 500]);
    expect(anyBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('hides out-of-range Under $50 preset for min=85, max=1500 and keeps aria-pressed strictly exclusive', async () => {
    const handleChange = jest.fn();
    const { container } = render(
      <Wrapper min={85} max={1500} initial={[85, 1500]} onChange={handleChange} />
    );

    expect(screen.queryByRole('button', { name: 'Under $50' })).not.toBeInTheDocument();

    const anyBtn = screen.getByRole('button', { name: 'Any' });
    const midBtn = screen.getByRole('button', { name: '$50-$150' });
    const highBtn = screen.getByRole('button', { name: '$150+' });
    const allButtons = [anyBtn, midBtn, highBtn];

    const expectOnlyPressed = (activeBtn: HTMLElement) => {
      for (const btn of allButtons) {
        expect(btn).toHaveAttribute('aria-pressed', btn === activeBtn ? 'true' : 'false');
      }
    };

    expectOnlyPressed(anyBtn);

    fireEvent.click(midBtn);
    expect(handleChange).toHaveBeenLastCalledWith([85, 150]);
    expectOnlyPressed(midBtn);

    fireEvent.click(highBtn);
    expect(handleChange).toHaveBeenLastCalledWith([150, 1500]);
    expectOnlyPressed(highBtn);

    fireEvent.click(anyBtn);
    expect(handleChange).toHaveBeenLastCalledWith([85, 1500]);
    expectOnlyPressed(anyBtn);

    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    { min: 200, max: 500, initial: [200, 500] as [number, number] },
    { min: 10, max: 40, initial: [10, 40] as [number, number] },
    { min: 60, max: 120, initial: [60, 120] as [number, number] },
    { min: 100, max: 100, initial: [100, 100] as [number, number] },
  ])(
    'hides preset button group when no fixed tier subdivides [$min, $max] while keeping sliders usable',
    ({ min, max, initial }) => {
      const handleChange = jest.fn();
      render(<Wrapper min={min} max={max} initial={initial} onChange={handleChange} />);

      expect(screen.queryByRole('group', { name: 'Price presets' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Any' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Under $50' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '$50-$150' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '$150+' })).not.toBeInTheDocument();

      const minSlider = screen.getByLabelText('Minimum price');
      const maxSlider = screen.getByLabelText('Maximum price');
      expect(minSlider).toBeInTheDocument();
      expect(maxSlider).toBeInTheDocument();

      if (min < max) {
        const nextMin = Math.min(max, min + 10);
        fireEvent.change(minSlider, { target: { value: String(nextMin) } });
        expect(handleChange).toHaveBeenLastCalledWith([nextMin, max]);
      }
    }
  );
});
