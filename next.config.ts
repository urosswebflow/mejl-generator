import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pdf-parse", "nodemailer", "imapflow", "exceljs"],
};

export default nextConfig;
