import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Add24Regular, CalendarClock24Regular, Money24Regular, NoteAdd24Regular, Search24Regular,
} from '@fluentui/react-icons';
import { useAuth } from '../contexts/AuthContext';
import { daysFromToday } from './helpers';
import { useUpcomingTasks } from './useUpcomingTasks';
import { BigButton, ConfirmSheet, LinkButton } from './ui';
import { AGENT_ENABLED, RECEIPT_UPLOADS_ENABLED } from '../lib/features';

/** The everyday jobs, stacked at the bottom of the screen where a thumb can reach them. */
export function HomeScreen() {
  const tasks = useUpcomingTasks();
  const due = tasks.data?.filter(t => daysFromToday(t.due_date) <= 0).length ?? 0;

  return (
    <div className="m-screen m-screen--thumb">
      <h1>What are you doing?</h1>
      <LinkButton to="/tasks" icon={<CalendarClock24Regular />}>
        {due > 0 ? `${due} ${due === 1 ? 'task' : 'tasks'} due` : 'Tasks'}
      </LinkButton>
      <div className="m-grid">
        <LinkButton to="/animals/new" icon={<Add24Regular />}>Add animal</LinkButton>
        <LinkButton to="/expenses/new" icon={<Money24Regular />}>Add expense</LinkButton>
      </div>
      <LinkButton to="/animals" icon={<Search24Regular />}>Find an animal</LinkButton>
      <LinkButton variant="primary" className="m-btn--hero" to="/events/new" icon={<NoteAdd24Regular />}>
        Record event
      </LinkButton>
    </div>
  );
}

interface Item {
  to: string;
  label: string;
}

const FARM: Item[] = [
  { to: '/events', label: 'All events' },
  { to: '/care-schedules', label: 'Care schedules' },
  { to: '/care-schedules/calendar', label: 'Care calendar' },
  { to: '/locations', label: 'Locations' },
  { to: '/livestreams', label: 'Livestreams' },
  ...(AGENT_ENABLED ? [{ to: '/agent', label: 'Ask AI agent' }] : []),
];

const BUSINESS: Item[] = [
  { to: '/expenses', label: 'Expenses' },
  ...(RECEIPT_UPLOADS_ENABLED ? [{ to: '/receipts/batch-upload', label: 'Upload many receipts' }] : []),
  { to: '/vendors', label: 'Vendors' },
  { to: '/products', label: 'Products' },
  { to: '/animals/import', label: 'Import animals (CSV)' },
  { to: '/events/import', label: 'Import events (CSV)' },
];

export function MoreScreen() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const isCustomer = user?.role === 'customer';

  const group = (title: string, items: Item[]) => (
    <>
      <h2>{title}</h2>
      <div className="m-choices">
        {items.map(item => (
          <Link key={item.to} to={item.to} className="m-choice">
            <span className="m-choice__title">{item.label}</span>
          </Link>
        ))}
      </div>
    </>
  );

  return (
    <div className="m-screen">
      {!isCustomer && group('Farm', FARM)}
      {!isCustomer && group('Records and money', BUSINESS)}
      {group('Account', [
        { to: '/profile', label: 'My profile' },
        ...(user?.role === 'admin' ? [{ to: '/admin/users', label: 'User management' }] : []),
      ])}
      <BigButton onClick={() => setConfirming(true)}>Sign out</BigButton>
      {confirming && (
        <ConfirmSheet
          title="Sign out?"
          confirmLabel="Sign out"
          onConfirm={() => { logout(); navigate('/login', { replace: true }); }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
