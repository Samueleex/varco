import { useT } from "./LangProvider";

export function Icon({
  d,
  size = 20,
  color = "currentColor",
  width = 2,
}: {
  d: string;
  size?: number;
  color?: string;
  width?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

// Logo di varco: una V blu attraversata da un percorso giallo che finisce in un segnaposto (con il foro).
// Il blu continua sotto il giallo, così tra i due colori non resta una riga chiara. Lo stesso disegno è in
// app/icon.svg (icona della scheda) e nella landing (public/landing).
const LOGO_BLUE =
  "M60.11 94.56 58.79 95.38 57.56 95.99 56.43 96.38 54.87 96.73 53.88 96.84 52.46 96.88 43.68 96.89 42.55 96.81 40.42 96.42 38.72 95.81 38.16 95.52 36.74 94.68 36.03 94.13 35.18 93.35 34.14 92.12 32.89 90.14 30.62 85.46 29.76 83.62 29.78 83.48 33.62 83.12 36.07 82.63 30.93 71.83 28.81 72.32 26.83 72.61 24.56 72.77 24.32 72.71 24.22 72.57 17.02 58.12 13.75 51.33 7.93 39.57 6.9 37.3 3.6 30.76 2.64 28.66 0.33 23.99 0 22.71 0.01 21.72 0.15 21.01 0.56 20.02 1.13 19.31 1.58 18.89 2.6 18.31 3.31 18.11 4.3 17.98 20.31 18.02 22.01 18.29 23.28 18.71 23.96 19.03 25.69 20.12 27.41 21.72 28.55 23.28 29.33 24.7 39.71 46.79 45.57 58.97 45.57 59.26 44.27 61.38 42.23 64.21 45.66 65.77 50.45 63.79 60.25 47.61 65.21 43.84 69.32 43.11 70.03 44.15 70.17 44.07 72.01 43.62 74.14 43.46 85.75 43.48 86.03 43.52 86.5 43.82 86.62 44.24 86.38 44.81 82.72 51.89 72.64 72.01 63.65 90.4 62.99 91.55 61.99 92.83 61.3 93.54Z";
const LOGO_YELLOW =
  "M29.66 83.41 24.36 72.86 24.42 72.78 25.69 72.73 27.96 72.46 29.52 72.18 31.78 71.61 33.34 71.04 35.18 70.19 37.02 69.09 38.16 68.27 39.91 66.76 40.89 65.77 42.12 64.35 43.61 62.37 44.54 60.96 47.26 56.28 51.29 48.92 53.26 45.66 55.44 42.97 57.56 40.97 58.13 40.52 60.4 39.05 62.66 37.94 65.07 37.12 67.05 36.69 68.19 36.51 70.45 36.37 86.39 36.31 86.38 36.17 77.05 21.58 76.19 19.88 75.78 18.75 75.63 18.04 75.48 17.19 75.38 15.77 75.47 13.79 75.95 11.66 76.65 9.96 77.2 8.97 78.23 7.56 79.14 6.57 80.51 5.42 81.93 4.54 83.06 3.99 84.33 3.57 85.47 3.29 86.88 3.12 88.72 3.11 90 3.28 91.56 3.7 92.69 4.1 94.25 4.97 95.81 6.09 97.22 7.56 98.23 8.97 98.82 10.11 99.51 11.81 99.93 13.93 100 15.63 99.95 16.76 99.56 18.75 99.09 20.02 98.38 21.44 87.67 38.29 86.88 39.36 85.75 40.48 84.62 41.3 83.48 41.9 82.78 42.16 80.79 42.71 78.95 43.01 76.68 43.3 72.15 43.6 70.74 43.9 69.74 44.2 68.19 44.92 66.23 46.23 64.63 47.78 63.94 48.64 63.2 49.77 61.94 52.18 56.78 62.94 54.22 67.9 53.23 69.6 51.96 71.58 50.25 73.85 49 75.26 46.51 77.56 44.81 78.83 42.69 80.14 40 81.41 38.02 82.11 35.32 82.81 32.63 83.25 31.22 83.38ZM89.29 20.79 88.3 20.96 87.03 20.95 86.03 20.76 85.04 20.34 84.11 19.74 83.34 18.97 82.74 18.04 82.32 17.05 82.12 16.34 82.04 15.06 82.15 14.21 82.44 13.22 83.15 11.95 83.77 11.24 84.33 10.78 85.61 10.05 86.74 9.79 87.87 9.71 88.87 9.81 90 10.19 90.99 10.76 91.7 11.38 92.56 12.51 93.13 13.79 93.31 14.78 93.31 16.06 92.99 17.33 92.58 18.18 91.7 19.31 91.22 19.74 90.28 20.36Z";

export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <path d={LOGO_BLUE} fill="#0046AD" />
      <path d={LOGO_YELLOW} fill="#FDCB02" fillRule="evenodd" />
    </svg>
  );
}

export function ScoreRing({
  score,
  size = 64,
  dark = false,
  good,
}: {
  score: number | null;
  size?: number;
  dark?: boolean;
  good: boolean;
}) {
  const t = useT();
  const r = 26;
  const c = 2 * Math.PI * r;
  const value = score ?? 0;
  const ring = dark ? (good ? "#FFD400" : "#FF9A9D") : good ? "#1D8A4E" : "#D92D20";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={score == null ? t.scoreNone : t.scoreAria(Math.round(value))}
      style={{ flex: "none" }}
    >
      <circle cx="32" cy="32" r={r} fill="none" stroke={dark ? "rgba(255,255,255,0.16)" : "#ECECEE"} strokeWidth="8" />
      {score != null && (
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={ring}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={`${(c * value) / 100} ${c}`}
          transform="rotate(-90 32 32)"
        />
      )}
      <text
        x="32"
        y="38"
        textAnchor="middle"
        fontSize="18"
        fontWeight="800"
        fill={dark ? "#FFFFFF" : "#111111"}
        fontFamily="ui-rounded, 'SF Pro Rounded', Nunito, sans-serif"
      >
        {score == null ? "–" : Math.round(value)}
      </text>
    </svg>
  );
}
