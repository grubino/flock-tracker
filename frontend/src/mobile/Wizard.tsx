import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Dismiss24Regular } from '@fluentui/react-icons';
import OfflineBanner from './OfflineBanner';
import { useBackHandler } from './back';
import { BigButton, ConfirmSheet, Message } from './ui';

export interface StepNav {
  /** Move to the next step (call right after storing an answer). */
  advance: () => void;
  /** Jump to the first unanswered step, or the check screen if there is none. */
  finish: () => void;
}

export interface Step {
  id: string;
  title: string;
  hint?: string;
  content: (nav: StepNav) => ReactNode;
  /** `false` blocks Next and Save */
  complete?: boolean;
  /** Tapping an answer moves on, so there is no Next button until there is an answer */
  autoAdvance?: boolean;
  /** Left blank, so Next reads "Skip" */
  blank?: boolean;
  /** Not visited on the way through; only opened from the check screen */
  reviewOnly?: boolean;
  /** Row on the check screen */
  summary?: { label: string; value: string };
}

interface WizardProps {
  name: string;
  steps: Step[];
  saveLabel: string;
  onSave: () => void;
  saving?: boolean;
  error?: string | null;
  /** Something would be lost by leaving */
  dirty: boolean;
  onExit: () => void;
  /** Editing an existing record: open on the check screen */
  startAtReview?: boolean;
  /** Very short flows: the last step saves directly */
  skipReview?: boolean;
  reviewExtra?: ReactNode;
}

const REVIEW = 'review';
/** A second tap inside this window is treated as an accidental double tap. */
const TAP_GUARD_MS = 350;

export default function Wizard({
  name, steps, saveLabel, onSave, saving, error, dirty, onExit, startAtReview, skipReview, reviewExtra,
}: WizardProps) {
  const visible = steps.filter(s => !s.reviewOnly);
  const [current, setCurrent] = useState(() => (startAtReview ? REVIEW : visible[0].id));
  // True while a single answer is being changed from the check screen
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<'advance' | 'finish' | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  const shownAt = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const index = steps.findIndex(s => s.id === current);
  const step: Step | undefined = steps[index];
  const firstIncomplete = steps.find(s => s.complete === false);

  const go = (id: string) => {
    setCurrent(id);
    if (id === REVIEW) setEditing(false);
  };

  const finish = () => {
    if (firstIncomplete) {
      setEditing(true);
      setCurrent(firstIncomplete.id);
    } else {
      go(REVIEW);
    }
  };

  const advance = () => {
    if (!step || step.complete === false) return;
    if (editing) {
      finish();
      return;
    }
    const next = steps.slice(index + 1).find(s => !s.reviewOnly);
    if (next) go(next.id);
    else if (skipReview) onSave();
    else go(REVIEW);
  };

  // Answers are state in the parent, so act on a request only after they have re-rendered:
  // the list of steps can depend on the answer just given.
  useEffect(() => {
    if (!pending) return;
    setPending(null);
    if (pending === 'advance') advance();
    else finish();
    // advance/finish are read from the render that set `pending`, which is the point
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const requestExit = () => (dirty ? setConfirmExit(true) : onExit());

  const back = () => {
    if (saving) return;
    if (!step) {
      if (startAtReview || visible.length === 0) requestExit();
      else go(visible[visible.length - 1].id);
    } else if (editing) {
      go(REVIEW);
    } else {
      const previous = steps.slice(0, index).reverse().find(s => !s.reviewOnly);
      if (previous) go(previous.id);
      else requestExit();
    }
  };
  useBackHandler(back);

  useEffect(() => {
    shownAt.current = performance.now();
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus();
  }, [current]);

  const guardDoubleTap = (e: MouseEvent) => {
    if (performance.now() - shownAt.current < TAP_GUARD_MS) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const position = step ? visible.indexOf(step) : visible.length;
  const total = visible.length + (skipReview ? 0 : 1);
  const showProgress = !startAtReview && !editing && position >= 0 && total > 1;
  const isLastStep = skipReview && step && visible[visible.length - 1] === step && !editing;
  const nav: StepNav = { advance: () => setPending('advance'), finish: () => setPending('finish') };

  return (
    <div className="m-fullscreen" onClickCapture={guardDoubleTap}>
      <header className="m-top">
        <button type="button" className="m-topbtn" onClick={requestExit} disabled={saving}>
          <Dismiss24Regular aria-hidden="true" /> Cancel
        </button>
        <span className="m-top__info">{showProgress ? `Step ${position + 1} of ${total}` : name}</span>
      </header>
      {showProgress && (
        <div className="m-progress" aria-hidden="true">
          <div style={{ width: `${((position + 1) / total) * 100}%` }} />
        </div>
      )}
      <OfflineBanner />

      <div className="m-body" ref={body}>
        <h1 ref={heading} tabIndex={-1}>{step ? step.title : startAtReview ? name : 'Check and save'}</h1>
        {step?.hint && <p className="m-hint">{step.hint}</p>}
        {step ? (
          <div key={step.id} className="m-stack">{step.content(nav)}</div>
        ) : (
          <div className="m-stack">
            {steps.filter(s => s.summary).map(s => (
              <button
                type="button"
                key={s.id}
                className="m-review"
                onClick={() => {
                  setEditing(true);
                  setCurrent(s.id);
                }}
              >
                <span className="m-review__text">
                  <span className="m-review__label">{s.summary!.label}</span>
                  <span className={s.complete === false ? 'm-review__needed' : 'm-review__value'}>
                    {s.complete === false ? 'Needed' : s.summary!.value}
                  </span>
                </span>
                <span className="m-review__change">Change</span>
              </button>
            ))}
            {reviewExtra}
          </div>
        )}
      </div>

      {error && <Message kind="error">{error}</Message>}

      <div className="m-actions">
        <BigButton className="m-actions__back" onClick={back} disabled={saving}>Back</BigButton>
        {!step ? (
          <BigButton variant="primary" disabled={saving || !!firstIncomplete} onClick={onSave}>
            {saving ? 'Saving…' : saveLabel}
          </BigButton>
        ) : !(step.autoAdvance && step.complete === false) && (
          <BigButton variant="primary" disabled={saving || step.complete === false} onClick={advance}>
            {saving ? 'Saving…' : editing ? 'Done' : isLastStep ? saveLabel : step.blank ? 'Skip' : 'Next'}
          </BigButton>
        )}
      </div>

      {confirmExit && (
        <ConfirmSheet
          title="Discard this?"
          message="It has not been saved."
          confirmLabel="Discard"
          cancelLabel="Keep going"
          onConfirm={onExit}
          onCancel={() => setConfirmExit(false)}
        />
      )}
    </div>
  );
}
