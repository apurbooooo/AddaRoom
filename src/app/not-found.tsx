import Link from "next/link";
import { BrandLogo } from "@/components/brand-logo";
import { AnimatedBackground } from "@/components/ui/animated-background";

export default function NotFound() {
  return (
    <AnimatedBackground
      variant="subtle"
      className="min-h-[100dvh] text-white flex flex-col"
    >
      <header className="border-b border-[#1a1a1a] bg-black/70 backdrop-blur-md px-6 py-4">
        <BrandLogo size="md" />
      </header>
      <main className="flex flex-1 items-center justify-center safe-area-page">
        <div className="w-full max-w-md rounded-2xl border border-[#2a2a2a] bg-[#111111] p-6 text-center shadow-2xl">
          <p className="text-xs font-bold uppercase tracking-[.18em] text-brand">
            404
          </p>
          <h1 className="mt-2 text-lg font-bold text-white">
            This page doesn&apos;t exist
          </h1>
          <p className="mt-2 text-xs leading-5 text-gray-400">
            The link may be mistyped, or the room it pointed to has ended.
            Check the room code, or start a new Adda from the home page.
          </p>
          <Link
            href="/"
            className="mt-5 inline-flex min-h-11 items-center justify-center rounded-xl bg-brand px-5 py-2.5 text-xs font-semibold text-black transition-colors hover:bg-cyan-300"
          >
            Return Home
          </Link>
        </div>
      </main>
    </AnimatedBackground>
  );
}
