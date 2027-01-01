import { useEffect, useId, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { claimRestoredPhoto, takePhoto } from './camera';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CheckmarkCircle32Filled } from '@fluentui/react-icons';
import { useBackHandler } from './back';
import { friendlyDate, localDate } from './helpers';

type Variant = 'primary' | 'secondary' | 'danger';

interface BigButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  icon?: ReactNode;
}

export function BigButton({ variant = 'secondary', icon, children, className = '', ...rest }: BigButtonProps) {
  return (
    <button type="button" className={`m-btn m-btn--${variant} ${className}`} {...rest}>
      {icon && <span className="m-btn__icon" aria-hidden="true">{icon}</span>}
      <span>{children}</span>
    </button>
  );
}

export function LinkButton({ to, variant = 'secondary', icon, children, className = '' }: {
  to: string;
  variant?: Variant;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link to={to} className={`m-btn m-btn--${variant} ${className}`}>
      {icon && <span className="m-btn__icon" aria-hidden="true">{icon}</span>}
      <span>{children}</span>
    </Link>
  );
}

export function Choices({ columns = 1, children }: { columns?: 1 | 2; children: ReactNode }) {
  return <div className={columns === 2 ? 'm-choices m-choices--grid' : 'm-choices'}>{children}</div>;
}

export function Choice({ title, subtitle, selected = false, image, onClick }: {
  title: ReactNode;
  subtitle?: ReactNode;
  selected?: boolean;
  image?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`m-choice ${selected ? 'm-choice--selected' : ''}`}
      aria-pressed={selected}
      onClick={onClick}
    >
      {image}
      <span className="m-choice__text">
        <span className="m-choice__title">{title}</span>
        {subtitle && <span className="m-choice__sub">{subtitle}</span>}
      </span>
      {selected && <CheckmarkCircle32Filled aria-hidden="true" className="m-choice__check" />}
    </button>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  hint?: string;
  multiline?: boolean;
  type?: 'text' | 'search' | 'date';
  inputMode?: 'text' | 'decimal' | 'numeric';
  /** Keyboard "go" key */
  onEnter?: () => void;
}

export function Field({ label, value, onChange, placeholder, error, hint, multiline, type = 'text', inputMode, onEnter }: FieldProps) {
  const id = useId();
  return (
    <div className="m-field">
      <label htmlFor={id}>{label}</label>
      {multiline ? (
        <textarea id={id} rows={5} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
      ) : (
        <input
          id={id}
          type={type}
          inputMode={inputMode}
          value={value}
          placeholder={placeholder}
          aria-invalid={!!error}
          autoComplete="off"
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
              onEnter?.();
            }
          }}
        />
      )}
      {hint && <p className="m-hint">{hint}</p>}
      {error && <p className="m-field__error" role="alert">{error}</p>}
    </div>
  );
}

/** Today / Yesterday are one tap; anything else opens the date picker. */
export function DateChoice({ value, onChange, onPicked, allowUnknown }: {
  value: string;
  onChange: (value: string) => void;
  onPicked: () => void;
  allowUnknown?: boolean;
}) {
  const isOther = value !== '' && value !== localDate() && value !== localDate(-1);
  const [picking, setPicking] = useState(isOther);
  const choose = (next: string) => {
    onChange(next);
    onPicked();
  };

  return (
    <>
      <Choices>
        <Choice title="Today" selected={!picking && value === localDate()} onClick={() => choose(localDate())} />
        <Choice title="Yesterday" selected={!picking && value === localDate(-1)} onClick={() => choose(localDate(-1))} />
        <Choice
          title="Another day"
          subtitle={isOther ? friendlyDate(value) : undefined}
          selected={picking}
          onClick={() => setPicking(true)}
        />
        {allowUnknown && <Choice title="Don't know" selected={!picking && value === ''} onClick={() => choose('')} />}
      </Choices>
      {picking && <Field label="Date" type="date" value={value} onChange={onChange} />}
    </>
  );
}

/** One big button that opens the camera or the file picker. */
export function FileButton({ label, accept, capture, variant, icon, onFile }: {
  label: string;
  accept: string;
  capture?: boolean;
  variant?: Variant;
  icon?: ReactNode;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // In the Android app the camera plugin is used: it can deliver the photo even if the app was closed
  const native = capture && Capacitor.isNativePlatform();

  const receive = useRef(onFile);
  useEffect(() => {
    receive.current = onFile;
  });
  useEffect(() => {
    const file = native ? claimRestoredPhoto() : null;
    if (file) receive.current(file);
  }, [native]);

  const open = () => {
    if (!native) input.current?.click();
    // If the plugin fails, the ordinary file input can still open the camera
    else takePhoto().then(file => { if (file) receive.current(file); }, () => input.current?.click());
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        capture={capture ? 'environment' : undefined}
        hidden
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
      <BigButton variant={variant} icon={icon} onClick={open}>{label}</BigButton>
    </>
  );
}

export function Message({ kind = 'info', children }: { kind?: 'info' | 'error' | 'warning'; children: ReactNode }) {
  return <div className={`m-message m-message--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="m-loading" role="status">
      <div className="m-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/** Bottom-anchored confirmation. The safe answer is the lowest button, nearest the thumb. */
export function ConfirmSheet({ title, message, confirmLabel, cancelLabel = 'Cancel', busy, onConfirm, onCancel }: {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useBackHandler(onCancel);
  const titleId = useId();
  return (
    <div className="m-sheet">
      <div className="m-sheet__panel" role="alertdialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {message && <p>{message}</p>}
        <BigButton variant="danger" disabled={busy} onClick={onConfirm}>{confirmLabel}</BigButton>
        <BigButton onClick={onCancel}>{cancelLabel}</BigButton>
      </div>
    </div>
  );
}

/** Shown after a save, so there is no doubt that it worked. */
export function DoneScreen({ title, queued, warning, children, onClose }: {
  title: string;
  queued?: boolean;
  warning?: string;
  /** Action buttons */
  children: ReactNode;
  onClose: () => void;
}) {
  useBackHandler(onClose);
  return (
    <div className="m-fullscreen">
      <div className="m-done" role="status">
        <CheckmarkCircle32Filled className="m-done__icon" aria-hidden="true" />
        <h1>{queued ? 'Saved on this phone' : title}</h1>
        {queued && <p>It will be sent when you have signal.</p>}
        {warning && <Message kind="warning">{warning}</Message>}
      </div>
      <div className="m-actions m-actions--stacked">{children}</div>
    </div>
  );
}
