import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, DM_Sans } from "next/font/google";
import BackToHome from "@/components/BackToHome";
import { isDbConfigured } from "@/lib/db";
import "./globals.css";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-cormorant",
  display: "swap",
});

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-dm-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Bean Label — Coffee Sticker Studio",
  description: "Design, store and print brew-guide stickers for your coffee beans.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#2C1B0E",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Read by lib/store, so the browser knows where labels live without asking.
    <html
      lang="en"
      className={`h-full antialiased ${cormorant.variable} ${dmSans.variable}`}
      data-storage={isDbConfigured() ? "cloud" : "local"}
    >
      <body className="min-h-full flex flex-col">
        <BackToHome />
        {children}
      </body>
    </html>
  );
}
