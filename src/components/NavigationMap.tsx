import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { WebView } from 'react-native-webview';
import { navigationMapPath, type NavigationMapProps } from '../domain/navigation';

export default function NavigationMap({ data, position }: NavigationMapProps) {
  const view = useRef<WebView>(null);
  const [loaded, setLoaded] = useState(0);
  const url =
    (process.env.EXPO_PUBLIC_API_BASE_URL || 'https://d3p5p0ti3es5d7.cloudfront.net').replace(
      /\/$/,
      '',
    ) + navigationMapPath;
  useEffect(() => {
    if (loaded)
      view.current?.injectJavaScript(
        `window.driveMateMap?.(${JSON.stringify({ type: 'route', data })});true;`,
      );
  }, [loaded, data]);
  useEffect(() => {
    if (loaded)
      view.current?.injectJavaScript(
        `window.driveMateMap?.(${JSON.stringify({ type: 'position', data: position })});true;`,
      );
  }, [loaded, position]);
  return (
    <WebView
      ref={view}
      source={{ uri: url }}
      style={{ flex: 1, minHeight: 220 }}
      originWhitelist={['https://*']}
      onShouldStartLoadWithRequest={(request) =>
        request.url.split('#')[0] === url.split('#')[0] || request.url === 'about:blank'
      }
      javaScriptCanOpenWindowsAutomatically={false}
      setSupportMultipleWindows={false}
      sharedCookiesEnabled={false}
      geolocationEnabled={false}
      onLoadEnd={() => setLoaded((value) => value + 1)}
      renderError={() => <Text>경로 지도를 불러오지 못했어요. 네트워크를 확인해 주세요.</Text>}
    />
  );
}
