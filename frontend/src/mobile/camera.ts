import { Camera, CameraResultType, CameraSource, type Photo } from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';

/*
 * Android may close the app to free memory while the camera is in front. The photo then arrives
 * after a fresh start (see RestoreCamera), so note which screen asked for it before leaving.
 */
const ASKED_FROM = 'camera_asked_from';
let restored: { screen: string; file: File } | null = null;

const currentScreen = () => window.location.pathname + window.location.search;

async function toFile(photo: Photo): Promise<File> {
  const url = photo.webPath ?? Capacitor.convertFileSrc(photo.path!);
  const blob = await (await fetch(url)).blob();
  return new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' });
}

/** Opens the camera. Null if no picture was taken. */
export async function takePhoto(): Promise<File | null> {
  localStorage.setItem(ASKED_FROM, currentScreen());
  try {
    const photo = await Camera.getPhoto({
      source: CameraSource.Camera,
      resultType: CameraResultType.Uri,
      quality: 85,
      // Big enough to read a receipt, and light on a phone that is short of memory
      width: 2000,
      height: 2000,
      saveToGallery: false,
    });
    return await toFile(photo);
  } catch (error) {
    if (/cancel/i.test((error as Error).message)) return null;
    throw error;
  } finally {
    localStorage.removeItem(ASKED_FROM);
  }
}

/** Keeps a photo that outlived the app, and says which screen to go back to. */
export async function restorePhoto(photo: Photo | undefined): Promise<string | null> {
  const screen = localStorage.getItem(ASKED_FROM);
  localStorage.removeItem(ASKED_FROM);
  if (screen && photo) restored = { screen, file: await toFile(photo) };
  return screen;
}

/** The restored photo, if this is the screen that asked for it. Handed out once. */
export function claimRestoredPhoto(): File | null {
  if (restored?.screen !== currentScreen()) return null;
  const { file } = restored;
  restored = null;
  return file;
}
