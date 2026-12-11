import type { MetadataRoute } from "next";
import { CITIES } from "@/lib/cities";
import { DICT } from "@/lib/i18n";

// Manifest della PWA, servito da Next su /manifest.webmanifest (lo usa anche la landing statica).
// Installata, varco si apre sull'app (/demo); la landing resta dentro l'app (scope "/").
// Le scorciatoie (pressione lunga sull'icona) aprono l'app già su una città.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "varco · percorsi accessibili",
    short_name: "varco",
    description: DICT.it.meta.description,
    lang: "it",
    dir: "ltr",
    start_url: "/demo",
    scope: "/",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: "#FFFFFF",
    categories: ["navigation", "travel", "utilities"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    shortcuts: CITIES.map((c) => ({
      name: c.name,
      description: `Mappa e percorsi a ${c.name}`,
      url: `/demo?citta=${c.slug}`,
      icons: [{ src: "/icons/icon-96.png", sizes: "96x96", type: "image/png" }],
    })),
  };
}
