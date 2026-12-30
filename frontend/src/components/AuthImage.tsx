import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import api from '../services/api';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  photoId: number;
  /** The small copy unless the whole photo is wanted. */
  full?: boolean;
};

/**
 * An animal photo. The server wants the login token, which a plain <img src> cannot send, so
 * the picture is fetched and shown from memory. It is fetched only once it is near the screen,
 * to spare the data allowance on long lists.
 */
export function AuthImage({ photoId, full = false, alt, ...props }: Props) {
  const path = `/api/photographs/${photoId}/${full ? 'file' : 'thumbnail'}`;
  const element = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();

  useEffect(() => {
    if (near || !element.current) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let url = '';
    let gone = false;
    api.get<Blob>(path, { responseType: 'blob' })
      .then(response => {
        if (gone) return;
        url = URL.createObjectURL(response.data);
        setLoaded({ path, url });
      })
      .catch(() => { /* the alt text stays in its place */ });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, near]);

  return <img ref={element} alt={alt} {...props} src={loaded?.path === path ? loaded.url : undefined} />;
}
