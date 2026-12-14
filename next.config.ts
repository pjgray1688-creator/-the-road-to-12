import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "16mb" } },
  serverExternalPackages: ["pdfkit"],
};
export default nextConfig;
