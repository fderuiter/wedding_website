import { fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SceneControlPad } from '../components/SceneControlPad';

describe('SceneControlPad', () => {
  it('renders 44x44 touch-manipulation directional buttons and invokes onMove with unit vectors', () => {
    const onMove = jest.fn();
    render(
      <SceneControlPad
        assetNoun="heart"
        assetTitle="Heart"
        onMove={onMove}
      />,
    );

    const group = screen.getByRole('group', { name: 'Heart movement controls' });
    expect(group).toHaveClass('grid-cols-3', 'gap-1.5', 'right-4', 'bottom-16');

    const up = screen.getByRole('button', { name: 'Move heart up' });
    const down = screen.getByRole('button', { name: 'Move heart down' });
    const left = screen.getByRole('button', { name: 'Move heart left' });
    const right = screen.getByRole('button', { name: 'Move heart right' });

    for (const button of [up, down, left, right]) {
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveClass('h-11', 'w-11', 'touch-manipulation');
    }

    fireEvent.click(up);
    expect(onMove).toHaveBeenLastCalledWith(0, 1, 'Moved up');

    fireEvent.click(down);
    expect(onMove).toHaveBeenLastCalledWith(0, -1, 'Moved down');

    fireEvent.click(left);
    expect(onMove).toHaveBeenLastCalledWith(-1, 0, 'Moved left');

    fireEvent.click(right);
    expect(onMove).toHaveBeenLastCalledWith(1, 0, 'Moved right');

    expect(screen.queryByRole('button', { name: /Break heart|Reconstruct heart/i })).not.toBeInTheDocument();
  });

  it('renders the center break/reconstruct button when showBreakAction is true and toggles its aria-label', () => {
    const onToggleBreak = jest.fn();
    const { rerender } = render(
      <SceneControlPad
        assetNoun="heart"
        assetTitle="Heart"
        onMove={jest.fn()}
        showBreakAction={true}
        isBroken={false}
        onToggleBreak={onToggleBreak}
      />,
    );

    const breakBtn = screen.getByRole('button', { name: 'Break heart' });
    expect(breakBtn).toHaveAttribute('type', 'button');
    expect(breakBtn).toHaveClass('h-11', 'w-11', 'touch-manipulation');

    fireEvent.click(breakBtn);
    expect(onToggleBreak).toHaveBeenCalledTimes(1);

    rerender(
      <SceneControlPad
        assetNoun="heart"
        assetTitle="Heart"
        onMove={jest.fn()}
        showBreakAction={true}
        isBroken={true}
        onToggleBreak={onToggleBreak}
      />,
    );

    const reconstructBtn = screen.getByRole('button', { name: 'Reconstruct heart' });
    expect(reconstructBtn).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Break heart' })).not.toBeInTheDocument();

    fireEvent.click(reconstructBtn);
    expect(onToggleBreak).toHaveBeenCalledTimes(2);
  });

  it('applies drawer-open offset and demo toolbar bottom classes and has zero axe violations', async () => {
    const { container } = render(
      <SceneControlPad
        assetNoun="interlocked rings"
        assetTitle="Interlocked Rings"
        onMove={jest.fn()}
        showBreakAction={true}
        isBroken={false}
        onToggleBreak={jest.fn()}
        controlsBottomClass="bottom-32"
        controlsRightClass="right-4 sm:right-[376px]"
      />,
    );

    const group = screen.getByRole('group', { name: 'Interlocked Rings movement controls' });
    expect(group).toHaveClass('bottom-32', 'sm:right-[376px]');
    expect(screen.getByRole('button', { name: 'Break interlocked rings' })).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
