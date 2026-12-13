import type { NextConfig } from "next";
const api = process.env.API_INTERNAL_URL || "http://127.0.0.1:4000";
if (process.env.VERCEL) {
  const url = new URL(api);
  if (
    url.protocol !== "https:" ||
    url.origin !== api ||
    url.username ||
    url.password
  )
    throw new Error(
      "Vercel requires an HTTPS API_INTERNAL_URL origin without credentials or a trailing slash.",
    );
}
const config: NextConfig = {
  transpilePackages: ["@accadio/contracts"],
  poweredByHeader: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self)",
          },
        ],
      },
    ];
  },
};
export default config;
