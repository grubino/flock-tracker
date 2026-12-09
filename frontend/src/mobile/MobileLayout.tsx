import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  AnimalRabbit24Regular, ArrowLeft24Regular, CalendarClock24Regular, Home24Regular,
  MoreHorizontal24Regular, NoteAdd24Regular,
} from '@fluentui/react-icons';
import { useAuth } from '../contexts/AuthContext';
import OfflineBanner from './OfflineBanner';
import { useExit } from './helpers';

const TABS = ['/', '/animals', '/tasks', '/more'];

const TITLES: Array<[RegExp, string]> = [
  [/^\/$/, 'Flock Tracker'],
  [/^\/animals\/import/, 'Import animals'],
  [/^\/animals\/\d+/, 'Animal'],
  [/^\/animals/, 'Animals'],
  [/^\/tasks/, 'Tasks'],
  [/^\/more/, 'More'],
  [/^\/events/, 'Events'],
  [/^\/care-schedules/, 'Care'],
  [/^\/expenses/, 'Expenses'],
  [/^\/receipts/, 'Receipts'],
  [/^\/vendors/, 'Vendors'],
  [/^\/locations/, 'Locations'],
  [/^\/products/, 'Products'],
  [/^\/livestreams/, 'Livestreams'],
  [/^\/agent/, 'Ask AI'],
  [/^\/profile/, 'Profile'],
  [/^\/admin/, 'Users'],
];

export default function MobileLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const exit = useExit('/');
  const main = useRef<HTMLElement>(null);
  const title = TITLES.find(([pattern]) => pattern.test(pathname))?.[1] ?? 'Flock Tracker';

  useEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [pathname]);

  const tabs = user?.role === 'customer'
    ? [
        { to: '/', label: 'Animals', icon: <AnimalRabbit24Regular /> },
        { to: '/more', label: 'More', icon: <MoreHorizontal24Regular /> },
      ]
    : [
        { to: '/', label: 'Home', icon: <Home24Regular /> },
        { to: '/animals', label: 'Animals', icon: <AnimalRabbit24Regular /> },
        { to: '/events/new', label: 'Record', icon: <NoteAdd24Regular />, className: 'm-nav__record' },
        { to: '/tasks', label: 'Tasks', icon: <CalendarClock24Regular /> },
        { to: '/more', label: 'More', icon: <MoreHorizontal24Regular /> },
      ];

  return (
    <div className="m-app">
      <header className="m-top">
        {!TABS.includes(pathname) && (
          <button type="button" className="m-topbtn" onClick={exit}>
            <ArrowLeft24Regular aria-hidden="true" /> Back
          </button>
        )}
        <span className="m-top__title">{title}</span>
      </header>
      <OfflineBanner />
      <main className="m-main" ref={main}>{children}</main>
      <nav className="m-nav" aria-label="Main">
        {tabs.map(tab => (
          <NavLink key={tab.to} to={tab.to} end={tab.to === '/'} className={tab.className}>
            <span aria-hidden="true">{tab.icon}</span>
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
