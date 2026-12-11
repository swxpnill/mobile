import Svg, { Circle, Path, Rect } from 'react-native-svg';

type Shape =
  | string // a path `d`
  | { circle: [cx: number, cy: number, r: number] }
  | { rect: [x: number, y: number, w: number, h: number, rx: number] };

/** Stroke icons copied from the canvas (24×24 grid). Add shapes as screens need them. */
const ICONS = {
  back: ['m15 18-6-6 6-6'],
  chevronRight: ['m9 18 6-6-6-6'],
  plus: ['M5 12h14M12 5v14'],
  check: ['M20 6 9 17l-5-5'],
  /** An error alert (canvas E1 wrong password). */
  alertCircle: [{ circle: [12, 12, 9] }, 'M12 8v5M12 16h.01'],
  /** Show password (canvas E2). */
  eye: ['M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z', { circle: [12, 12, 3] }],
  /** Hide password: the eye struck through. */
  eyeOff: [
    'M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 9.5 7 9.5 7a15.6 15.6 0 0 1-2.2 3.1',
    'M6.6 6.6C3.9 8.4 2.5 12 2.5 12s3.5 7 9.5 7a9.2 9.2 0 0 0 5.4-1.6',
    'M9.9 9.9a3 3 0 0 0 4.2 4.2',
    'm3 3 18 18',
  ],
  menu: ['M4 6h16M4 12h16M4 18h16'],
  grid: [
    { rect: [3, 3, 7, 7, 1.5] },
    { rect: [14, 3, 7, 7, 1.5] },
    { rect: [14, 14, 7, 7, 1.5] },
    { rect: [3, 14, 7, 7, 1.5] },
  ],
  orders: [
    { rect: [8, 2, 8, 4, 1] },
    'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2',
    'M12 11h4M12 16h4M8 11h.01M8 16h.01',
  ],
  truck: [
    'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2',
    'M15 18H9',
    'M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14',
    { circle: [17, 18, 2] },
    { circle: [7, 18, 2] },
  ],
  scales: [
    'm16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z',
    'm2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z',
    'M7 21h10M12 3v18M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2',
  ],
  user: [{ circle: [12, 8, 5] }, 'M20 21a8 8 0 0 0-16 0'],
  users: [
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
    { circle: [9, 7, 4] },
    'M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  ],
  box: [
    'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z',
    'm3.3 7 8.7 5 8.7-5M12 22V12',
  ],
  wallet: [
    'M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1',
    'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4',
  ],
  chart: ['M3 3v18h18M18 17V9M13 17V5M8 17v-3'],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12'],
  factory: [
    'M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z',
    'M17 18h1M12 18h1M7 18h1',
  ],
  shield: [
    'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
  ],
  sliders: ['M20 7h-9M14 17H5', { circle: [17, 17, 3] }, { circle: [7, 7, 3] }],
  /** Stacked layers (board 53 setup guide bar). */
  layers: ['M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9'],
  info: [{ circle: [12, 12, 10] }, 'M12 16v-4M12 8h.01'],
  search: [{ circle: [11, 11, 8] }, 'm21 21-4.3-4.3'],
  close: ['M18 6 6 18M6 6l12 12'],
  chevronDown: ['m6 9 6 6 6-6'],
  phone: [
    'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z',
  ],
  message: ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'],
  /** Square speech bubble (Request vehicle, Send on WhatsApp). */
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z'],
  pencil: ['M21.17 6.81a2.83 2.83 0 0 0-4-4L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5Z', 'm15 5 4 4'],
  trash: ['M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  share: ['M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13'],
  more: [{ circle: [12, 12, 1] }, { circle: [19, 12, 1] }, { circle: [5, 12, 1] }],
  lock: [{ rect: [3, 11, 18, 11, 2] }, 'M7 11V7a5 5 0 0 1 10 0v4'],
  wifiOff: [
    'M12 20h.01M8.5 16.43a5 5 0 0 1 7 0M2 8.82a15 15 0 0 1 4.17-2.65M10.66 5c4.01-.36 8.14.9 11.34 3.76M16.85 11.25a10 10 0 0 1 2.22 1.68M5 13a10 10 0 0 1 5.24-2.76M2 2l20 20',
  ],
  backspace: [
    'M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z',
    'm12 9 6 6',
    'm18 9-6 6',
  ],
  alert: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  clock: [{ circle: [12, 12, 10] }, 'M12 6v6l4 2'],
  arrowUpRight: ['M7 7h10v10M7 17 17 7'],
  calendar: [{ rect: [3, 4, 18, 18, 2] }, 'M16 2v4M8 2v4M3 10h18'],
  file: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4M8 13h8M8 17h5'],
  /** Spreadsheet (board 23 "Excel"). */
  fileGrid: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4M8 13h2M14 13h2M8 17h2M14 17h2'],
  /** Plain page (board 23 "PDF"). */
  fileBlank: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4'],
  /** Notifications (boards 15, 37). */
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  /** Short closed (board 37). */
  ban: [{ circle: [12, 12, 10] }, 'm4.9 4.9 14.2 14.2'],
  /** Customer (board 39). */
  building: ['M3 21V9l9-6 9 6v12M9 21v-6h6v6'],
  mail: [{ rect: [3, 5, 18, 14, 2] }, 'm3 7 9 6 9-6'],
  /** Canvas E4 (Forgot password). */
  key: [{ circle: [8, 15, 4] }, 'm10.8 12.2 9.2-9.2M16 7l3 3M18 5l2 2'],
  /** A phone as a device, not a call (canvas E5 warning). */
  smartphone: [{ rect: [5, 2, 14, 20, 2] }, 'M12 18h.01'],
  /** Opens another app (canvas E3 "Open email app"). */
  externalLink: ['M14 3h7v7M21 3l-9 9M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5'],
  refresh: ['M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5'],
  arrowRight: ['M5 12h14M12 5l7 7-7 7'],
  /** Broker (board 39). */
  userPlus: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', { circle: [9, 7, 4] }, 'M19 8v6M22 11h-6'],
  /** Transporter (board 39). */
  van: ['M2 6h12v10H2zM14 10h4l4 4v2h-8', { circle: [6.5, 18, 2] }, { circle: [17.5, 18, 2] }],
  mapPin: ['M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0', { circle: [12, 10, 3] }],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 22,
  color,
  strokeWidth = 1.75,
}: {
  name: IconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const stroke = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      {(ICONS[name] as Shape[]).map((s, i) => {
        if (typeof s === 'string') return <Path key={i} d={s} {...stroke} />;
        if ('circle' in s) {
          const [cx, cy, r] = s.circle;
          return <Circle key={i} cx={cx} cy={cy} r={r} {...stroke} />;
        }
        const [x, y, width, height, rx] = s.rect;
        return <Rect key={i} x={x} y={y} width={width} height={height} rx={rx} {...stroke} />;
      })}
    </Svg>
  );
}
