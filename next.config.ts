import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "16mb" } },
  serverExternalPackages: ["pdfkit"],
  async headers() {
    return [{
      source: "/member-hub/activate",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "private, no-store" },
      ],
    }];
  },
};
export default nextConfig;
