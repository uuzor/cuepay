import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Serif, Inter } from "next/font/google";

import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

const plexSerif = IBM_Plex_Serif({
  variable: "--font-plex-serif",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
});

export const metadata: Metadata = {
  title: "cuefinance — Money Finance for Cardano",
  description:
    "Invoicing, approvals, batch payments and payroll for teams on policy-bound smart wallets. No single key can drain a team wallet.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body
        className={`${inter.variable} ${plexSerif.variable} ${plexMono.variable} font-sans`}
      >
        {children}
      </body>
    </html>
  );
}
