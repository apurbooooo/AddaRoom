import type { Metadata, Viewport } from "next";
import "./globals.css";
import { InteractionGuard } from "@/components/interaction-guard";

export const metadata: Metadata = {
  title: "AddaRoom — Your Circle. Your Room. Your Adda.",
  description: "A private place to watch, talk, share and hang out with your favorite people. Free, open-source, and registration-free.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "AddaRoom",
  },
  icons: {
    icon: [
      { url: "/brand/addaroom-favicon.svg", type: "image/svg+xml" },
      { url: "/brand/addaroom-symbol.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.svg", sizes: "192x192", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.svg", sizes: "512x512", type: "image/svg+xml" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/icon-192.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // App-like PWA: page itself never zooms; only the shared-screen
  // stage pinch-zooms (its own pointer handlers).
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#070A12",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="min-h-[100dvh] bg-[#070A12] text-white flex flex-col" suppressHydrationWarning>
        <InteractionGuard />
        {children}
      </body>
    </html>
  );
}
