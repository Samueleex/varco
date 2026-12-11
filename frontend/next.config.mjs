/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // "/" serves the static landing (public/landing); the app lives at /demo
  async rewrites() {
    return [{ source: "/", destination: "/landing/index.html" }];
  },
  // the service worker (PWA) must always be fetched fresh, or an update would wait for the HTTP cache
  async headers() {
    return [{ source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] }];
  },
};
export default nextConfig;
