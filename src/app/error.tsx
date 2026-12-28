"use client";

import { useEffect } from "react";
import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { AnimatedBackground } from "@/components/ui/animated-background";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("AddaRoom page error:", error);
  }, [error]);

  return (
    <AnimatedBackground
      variant="subtle"
      className="min-h-[100dvh] text-white flex flex-col"
    >
      <header className="border-b border-[#1a1a1a] bg-black/70 backdrop-blur-md px-6 py-4">
        <BrandLogo size="md" />
      </header>
      <main className="flex flex-1 items-center justify-center safe-area-page">
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-[#2a2a2a] bg-[#111111] p-6 text-center shadow-2xl"
        >
          <h1 className="text-lg font-bold text-white">Something went wrong</h1>
          <p className="mt-2 text-xs leading-5 text-gray-400">
            This page hit an unexpected error. Trying again usually fixes
            it — your room and session are not affected.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              onClick={reset}
              className="min-h-11 rounded-xl bg-brand px-5 py-2.5 text-xs font-semibold text-black transition-colors hover:bg-cyan-300"
            >
              Try again
            </button>
            <Link
              href="/"
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#1a1a1a] px-5 py-2.5 text-xs font-semibold text-gray-200 transition-colors hover:bg-[#2a2a2a]"
            >
              Return Home
            </Link>
          </div>
        </div>
      </main>
    </AnimatedBackground>
  );
}
