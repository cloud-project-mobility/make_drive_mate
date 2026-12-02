import { useEffect, useRef, useState } from 'react';
import { navigationMapPath, type NavigationMapProps } from '../domain/navigation';

export default function NavigationMap({ data, position }: NavigationMapProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    if (loaded)
      frame.current?.contentWindow?.postMessage({ type: 'route', data }, window.location.origin);
  }, [data, loaded]);
  useEffect(() => {
    if (loaded)
      frame.current?.contentWindow?.postMessage(
        { type: 'position', data: position },
        window.location.origin,
      );
  }, [position, loaded]);
  return (
    <iframe
      title="DriveMate 경로 지도"
      ref={frame}
      src={navigationMapPath}
      onLoad={() => setLoaded((value) => value + 1)}
      style={{ flex: 1, width: '100%', minHeight: 220, border: 0, background: '#eef2f8' }}
    />
  );
}
