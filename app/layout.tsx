import type { Metadata, Viewport } from "next";
import BackToHome from "@/components/BackToHome";
import { isDbConfigured } from "@/lib/db";
import "./globals.css";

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
      className="h-full antialiased"
      data-storage={isDbConfigured() ? "cloud" : "local"}
    >
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@400;500;600;700&family=DM+Sans:wght@400;500;600;700&display=swap"
        />
      </head>
      <body className="min-h-full flex flex-col">
        <BackToHome />
        {children}
      </body>
    </html>
  );
}
