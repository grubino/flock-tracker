import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { restorePhoto } from './camera';

/** Returns to the screen that opened the camera, if Android closed the app in the meantime. */
export default function RestoreCamera() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const listener = CapacitorApp.addListener('appRestoredResult', async result => {
      if (result.pluginId !== 'Camera') return;
      const screen = await restorePhoto(result.success ? result.data : undefined).catch(() => null);
      if (screen) navigate(screen);
    });
    return () => {
      void listener.then(handle => handle.remove());
    };
  }, [navigate]);

  return null;
}
