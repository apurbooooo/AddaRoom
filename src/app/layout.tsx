import type { Metadata, Viewport } from "next";
import "./globals.css";
import { InteractionGuard } from "@/components/interaction-guard";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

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
    icon: [{ url: "/logos/addaroom_app_icon.svg", type: "image/svg+xml" }],
    // /apple-icon is the ImageResponse PNG render from
    // src/app/apple-icon.tsx — iOS ignores SVG apple-touch-icons, and
    // defining metadata.icons suppresses the file-convention link tag.
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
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
  themeColor: "#143D44",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="min-h-[100dvh] bg-[#070A12] text-white flex flex-col" suppressHydrationWarning>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <InteractionGuard />
        {children}
      </body>
    </html>
  );
}
