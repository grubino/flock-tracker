import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';

type Handler = () => void;

// The most recently mounted handler wins, so a confirm sheet overrides the screen beneath it.
const handlers: Handler[] = [];

export function pressBack(canGoBack: boolean): void {
  const top = handlers[handlers.length - 1];
  if (top) top();
  else if (canGoBack) window.history.back();
  else CapacitorApp.exitApp();
}

/** Take over the Android back button while the calling component is mounted. */
export function useBackHandler(handler: Handler): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    const entry = () => latest.current();
    handlers.push(entry);
    return () => {
      handlers.splice(handlers.lastIndexOf(entry), 1);
    };
  }, []);
}

export function installBackButton(): void {
  if (!Capacitor.isNativePlatform()) return;
  CapacitorApp.addListener('backButton', ({ canGoBack }) => pressBack(canGoBack));
}
