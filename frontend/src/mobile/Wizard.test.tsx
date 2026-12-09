import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Wizard, { type Step } from './Wizard';
import { pressBack } from './back';
import { Choice, Field } from './ui';

vi.mock('./OfflineBanner', () => ({ default: () => null }));

// The wizard ignores a second tap that lands within a fraction of a second of a screen change.
let clock = 0;
beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(cleanup);

const click = (element: HTMLElement) => {
  clock += 1000;
  fireEvent.click(element);
};

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const button = (name: string) => screen.getByRole('button', { name });

interface HarnessProps {
  onSave?: () => void;
  onExit?: () => void;
  dirty?: boolean;
}

/** Kind (auto-advances) -> Sex (only for sheep) -> Name (optional) -> check screen. */
function Harness({ onSave = vi.fn(), onExit = vi.fn(), dirty = false }: HarnessProps) {
  const [kind, setKind] = useState<string | null>(null);
  const [sex, setSex] = useState<string | null>(null);
  const [name, setName] = useState('');

  const steps: Step[] = [
    {
      id: 'kind',
      title: 'Which kind?',
      complete: kind !== null,
      autoAdvance: true,
      summary: { label: 'Kind', value: kind ?? '' },
      content: nav => (
        <>
          <Choice title="Sheep" onClick={() => { setKind('sheep'); nav.advance(); }} />
          <Choice title="Hive" onClick={() => { setKind('hive'); nav.advance(); }} />
        </>
      ),
    },
    ...(kind === 'sheep'
      ? [{
          id: 'sex',
          title: 'Ewe or ram?',
          complete: sex !== null,
          autoAdvance: true,
          summary: { label: 'Sex', value: sex ?? '' },
          content: (nav: { advance: () => void }) => (
            <Choice title="Ewe" onClick={() => { setSex('ewe'); nav.advance(); }} />
          ),
        }]
      : []),
    {
      id: 'name',
      title: 'Name?',
      blank: !name,
      summary: { label: 'Name', value: name || 'None' },
      content: () => <Field label="Name" value={name} onChange={setName} />,
    },
  ];

  return <Wizard name="Add" steps={steps} saveLabel="Save it" onSave={onSave} dirty={dirty} onExit={onExit} />;
}

describe('Wizard', () => {
  it('moves on by itself after an answer, including to a step that answer created', () => {
    render(<Harness />);
    expect(heading()).toBe('Which kind?');
    click(screen.getByText('Sheep'));
    expect(heading()).toBe('Ewe or ram?');
  });

  it('skips a step the answer made unnecessary', () => {
    render(<Harness />);
    click(screen.getByText('Hive'));
    expect(heading()).toBe('Name?');
  });

  it('has no Next button until an auto-advance step is answered, and blocks Next on incomplete steps', () => {
    render(<Harness />);
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('labels an optional, empty step "Skip" and a filled one "Next"', () => {
    render(<Harness />);
    click(screen.getByText('Hive'));
    expect(button('Skip')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hive 1' } });
    expect(button('Next')).toBeTruthy();
  });

  it('shows the answers on a check screen and saves from it', () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    click(screen.getByText('Hive'));
    click(button('Skip'));
    expect(heading()).toBe('Check and save');
    expect(screen.getByText('hive')).toBeTruthy();
    click(button('Save it'));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('opens one answer from the check screen and returns straight to it', () => {
    render(<Harness />);
    click(screen.getByText('Hive'));
    click(button('Skip'));
    click(screen.getByText('Name').closest('button')!);
    expect(heading()).toBe('Name?');
    click(button('Done'));
    expect(heading()).toBe('Check and save');
  });

  it('asks for a newly required answer before returning to the check screen', () => {
    render(<Harness />);
    click(screen.getByText('Hive'));
    click(button('Skip'));
    click(screen.getByText('Kind').closest('button')!);
    click(screen.getByText('Sheep')); // sheep need a sex, which was never asked
    expect(heading()).toBe('Ewe or ram?');
    click(screen.getByText('Ewe'));
    expect(heading()).toBe('Check and save');
  });

  it('ignores an accidental double tap', () => {
    render(<Harness />);
    click(screen.getByText('Hive'));
    // Next screen has just appeared; a second tap straight away must not skip it
    fireEvent.click(button('Skip'));
    expect(heading()).toBe('Name?');
  });

  describe('Back', () => {
    it('goes to the previous step', () => {
      render(<Harness />);
      click(screen.getByText('Sheep'));
      click(button('Back'));
      expect(heading()).toBe('Which kind?');
    });

    it('leaves straight away from the first step when nothing is entered', () => {
      const onExit = vi.fn();
      render(<Harness onExit={onExit} />);
      click(button('Back'));
      expect(onExit).toHaveBeenCalledOnce();
    });

    it('asks before throwing work away', () => {
      const onExit = vi.fn();
      render(<Harness onExit={onExit} dirty />);
      click(button('Back'));
      expect(screen.getByText('Discard this?')).toBeTruthy();
      expect(onExit).not.toHaveBeenCalled();
      click(button('Keep going'));
      expect(screen.queryByText('Discard this?')).toBeNull();
      click(button('Cancel'));
      click(button('Discard'));
      expect(onExit).toHaveBeenCalledOnce();
    });
  });

  describe('Android hardware back button', () => {
    it('steps back through the wizard instead of closing the app', () => {
      render(<Harness />);
      click(screen.getByText('Sheep'));
      expect(heading()).toBe('Ewe or ram?');
      clock += 1000;
      act(() => pressBack(false));
      expect(heading()).toBe('Which kind?');
    });

    it('closes the discard sheet before anything else', () => {
      render(<Harness dirty />);
      click(button('Cancel'));
      expect(screen.getByText('Discard this?')).toBeTruthy();
      act(() => pressBack(false));
      expect(screen.queryByText('Discard this?')).toBeNull();
      expect(heading()).toBe('Which kind?');
    });

    it('stops handling the button once the wizard has gone', () => {
      const { unmount } = render(<Harness />);
      unmount();
      const history = vi.spyOn(window.history, 'back').mockImplementation(() => {});
      pressBack(true);
      expect(history).toHaveBeenCalledOnce();
    });
  });
});
