import { Image, Platform, StyleSheet } from 'react-native';
import Svg, { Circle, Path, Rect, SvgXml } from 'react-native-svg';

const route = 'M46 470C96 410 70 350 150 318S290 262 300 178';
const motion = `<style>
  .flow{animation:travel 1.6s linear infinite}
  .pulse{transform-origin:300px 170px;animation:signal 2s ease-out infinite}
  @keyframes travel{to{stroke-dashoffset:-40}}
  @keyframes signal{from{transform:scale(.6);opacity:.9}to{transform:scale(2.4);opacity:0}}
  @media(prefers-reduced-motion:reduce){.flow,.pulse{animation:none}}
</style>`;

const map = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 478" width="390" height="478" preserveAspectRatio="none">
  <defs>
    <linearGradient id="sky" x2="0%" y2="100%"><stop stop-color="#3460C8"/><stop offset=".74" stop-color="#22397A"/><stop offset="1" stop-color="#17285A"/></linearGradient>
    <radialGradient id="light"><stop stop-color="#91B3FF" stop-opacity=".53"/><stop offset="1" stop-color="#91B3FF" stop-opacity="0"/></radialGradient>
    <linearGradient id="track" x1="0%" y1="100%" x2="100%" y2="0%"><stop stop-color="#2E6AF0"/><stop offset="1" stop-color="#9DB8FF"/></linearGradient>
    <linearGradient id="fade" x2="0%" y2="100%"><stop stop-color="#17285A" stop-opacity="0"/><stop offset="1" stop-color="#17285A"/></linearGradient>
  </defs>
  <rect width="390" height="478" fill="url(#sky)"/>
  <ellipse cx="300" cy="170" rx="172" ry="160" fill="url(#light)"/>
  <path fill="none" stroke="#C8DAFF" stroke-opacity=".18" d="M-20 120L410 40M-20 210L410 130M-20 300L410 220M-20 390L410 310M-20 480L410 400M30 -10L110 540M130 -10L210 540M230 -10L310 540M330 -10L410 540"/>
  <path fill="#C8DAFF" fill-opacity=".10" stroke="#D2E1FF" stroke-opacity=".22" d="M48 150L118 137L127 196L57 209ZM150 266L214 254L224 318L160 330ZM248 72L312 60L320 112L256 124ZM60 330L122 318L132 380L70 392ZM262 300L330 287L338 340L270 353Z"/>
  <g fill="none" stroke-linecap="round"><path d="${route}" stroke="#5B8CFF" stroke-width="17" opacity=".11"/><path d="${route}" stroke="#5B8CFF" stroke-width="10" opacity=".23"/><path d="${route}" stroke="url(#track)" stroke-width="4.5"/><path class="flow" d="${route}" stroke="white" stroke-width="2" stroke-dasharray="6 14" opacity=".85"/></g>
  <circle cx="46" cy="470" r="9" fill="#22397A" stroke="white" stroke-width="3"/>
  <circle class="pulse" cx="300" cy="170" r="16" fill="none" stroke="#9DB8FF" stroke-width="2"/>
  <circle cx="300" cy="170" r="11" fill="white"/><circle cx="300" cy="170" r="5" fill="#2E6AF0"/>
  <rect x="0" y="372" width="390" height="106" fill="url(#fade)"/>
</svg>`;
const webImage = {
  uri:
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(map.replace('<defs>', motion + '<defs>')),
};

export function WelcomeMap() {
  return Platform.OS === 'web' ? (
    <Image
      accessible={false}
      source={webImage}
      resizeMode="stretch"
      style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
    />
  ) : (
    <SvgXml
      xml={map}
      width="100%"
      height="100%"
      style={StyleSheet.absoluteFill}
      accessible={false}
    />
  );
}

export function DriveMateMark() {
  return (
    <Svg width={30} height={30} viewBox="0 0 30 30" aria-hidden accessible={false}>
      <Rect width={30} height={30} rx={9} fill="#2E6AF0" />
      <Path
        d="M9 21.5c0-6.5 12-3.5 12-11"
        fill="none"
        stroke="white"
        strokeWidth={2.4}
        strokeLinecap="round"
      />
      <Circle cx={9} cy={21.5} r={2.6} fill="white" />
      <Circle cx={21} cy={9.5} r={3.3} fill="none" stroke="white" strokeWidth={2.2} />
    </Svg>
  );
}
