import type { Metadata, Viewport } from "next";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import { DEFAULT_LANG, DICT } from "@/lib/i18n";
import PwaRegister from "@/components/PwaRegister";
import SystemBars from "@/components/SystemBars";

// Italian by default; LangProvider updates title, description and <html lang> on the client
// PWA: manifest in app/manifest.ts, icone in app/ (icon.svg, apple-icon.png, favicon.ico) e public/icons,
// service worker in public/sw.js (registrato da PwaRegister)
export const metadata: Metadata = {
  title: DICT[DEFAULT_LANG].meta.title,
  description: DICT[DEFAULT_LANG].meta.description,
  applicationName: "varco",
  appleWebApp: { capable: true, title: "varco", statusBarStyle: "default" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#FFFFFF" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang={DEFAULT_LANG}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Nunito:wght@600;700;800&family=Inter:wght@400;500;600&display=swap"
        />
      </head>
      <body>
        <PwaRegister />
        <SystemBars />
        {children}
      </body>
    </html>
  );
}
