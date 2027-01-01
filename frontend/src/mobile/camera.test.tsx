import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Camera } from '@capacitor/camera';
import { claimRestoredPhoto, restorePhoto, takePhoto } from './camera';
import { FileButton } from './ui';

vi.mock('@capacitor/camera', () => ({
  Camera: { getPhoto: vi.fn() },
  CameraResultType: { Uri: 'uri' },
  CameraSource: { Camera: 'CAMERA' },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, convertFileSrc: (path: string) => path },
}));

const photo = { webPath: 'blob:photo', format: 'jpeg', saved: false };

describe('camera', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.pushState({}, '', '/expenses/new');
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['x']) })));
    vi.mocked(Camera.getPhoto).mockReset().mockResolvedValue(photo);
  });

  it('remembers the asking screen only while the camera is open', async () => {
    vi.mocked(Camera.getPhoto).mockImplementation(async () => {
      expect(localStorage.getItem('camera_asked_from')).toBe('/expenses/new');
      return photo;
    });
    expect((await takePhoto())?.type).toBe('image/jpeg');
    expect(localStorage.getItem('camera_asked_from')).toBeNull();
  });

  it('treats backing out of the camera as no photo', async () => {
    vi.mocked(Camera.getPhoto).mockRejectedValue(new Error('User cancelled photos app'));
    expect(await takePhoto()).toBeNull();
  });

  it('hands a photo that outlived the app to the screen that asked, once', async () => {
    localStorage.setItem('camera_asked_from', '/expenses/new');
    window.history.pushState({}, '', '/');
    expect(await restorePhoto(photo)).toBe('/expenses/new');
    expect(claimRestoredPhoto()).toBeNull();

    window.history.pushState({}, '', '/expenses/new');
    const onFile = vi.fn();
    render(<FileButton label="Take a photo" accept="image/*" capture onFile={onFile} />);
    await waitFor(() => expect(onFile).toHaveBeenCalledTimes(1));
    expect(claimRestoredPhoto()).toBeNull();
  });

  it('opens the camera from the button', async () => {
    const onFile = vi.fn();
    render(<FileButton label="Take a photo" accept="image/*" capture onFile={onFile} />);
    fireEvent.click(screen.getByRole('button', { name: 'Take a photo' }));
    await waitFor(() => expect(onFile).toHaveBeenCalledTimes(1));
  });
});
