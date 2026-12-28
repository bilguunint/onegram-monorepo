import type { NextConfig } from "next";

// Cloud Run: NEXT_STANDALONE=1 builds a self-contained server (Dockerfile). No effect elsewhere.
const nextConfig: NextConfig = {
  ...(process.env.NEXT_STANDALONE ? { output: "standalone" as const, outputFileTracingRoot: __dirname } : {}),
};

export default nextConfig;
