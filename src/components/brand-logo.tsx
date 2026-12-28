import React from "react";
import Link from "next/link";
import Image from "next/image";

interface BrandLogoProps {
  size?: "sm" | "md" | "lg";
  withTagline?: boolean;
  symbolOnly?: boolean;
  hideBadge?: boolean;
  className?: string;
  /** Override when onClick does something other than go home (e.g. leave room). */
  ariaLabel?: string;
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}

// AddaRoom is dark-only (html.dark, near-black surfaces), so the dark
// variants from public/logos/ are used throughout:
// - full logo: addaroom_full_logo_dark.svg (800x192, transparent —
//   no badge background, so it blends into the navy theme)
// - icon mark: addaroom_icon_mark_dark.svg (180x192, transparent)
// Heights: sm 28px (footer / room header), md 36px (site header),
// lg 44px. Widths follow each asset's aspect ratio — no distortion.
const sizes = {
  sm: { height: 28, fullWidth: 117 },
  md: { height: 36, fullWidth: 150 },
  lg: { height: 44, fullWidth: 183 },
};

export function BrandLogo({ size = "md", withTagline = false, symbolOnly = false, hideBadge = false, className = "", ariaLabel = "AddaRoom Home", onClick }: BrandLogoProps) {
  const current = sizes[size];

  return (
    <Link
      href="/"
      onClick={onClick}
      className={`inline-flex min-h-11 items-center gap-2.5 group select-none transition-transform active:scale-95 ${className}`}
      aria-label={ariaLabel}
    >
      {symbolOnly ? (
        <>
        <Image
          src="/logos/addaroom_icon_mark.svg?v=2"
          alt="AddaRoom"
          width={current.height}
          height={current.height}
          className="logo-light logo-light--mark object-contain"
          style={{ width: current.height, height: current.height }}
          priority
          unoptimized
        />
        <Image
          src="/logos/addaroom_icon_mark_dark.svg?v=2"
          alt="AddaRoom"
          width={current.height}
          height={current.height}
          className="logo-dark object-contain transition-transform duration-300 group-hover:scale-[1.03]"
          style={{ width: current.height, height: current.height }}
          priority
          unoptimized
        />
        </>
      ) : (
        <>
          {/* Compact / mobile: icon mark only, so the header stays uncrowded. */}
          <Image
            src="/logos/addaroom_icon_mark.svg?v=2"
            alt="AddaRoom"
            width={current.height}
            height={current.height}
            className="logo-light logo-light--icon object-contain"
            style={{ width: current.height, height: current.height }}
            priority
            unoptimized
          />
          <Image
            src="/logos/addaroom_icon_mark_dark.svg?v=2"
            alt="AddaRoom"
            width={current.height}
            height={current.height}
            className="logo-dark object-contain transition-transform duration-300 group-hover:scale-[1.03] sm:hidden"
            style={{ width: current.height, height: current.height }}
            priority
            unoptimized
          />
          {/* Desktop: full horizontal logo. */}
          <Image
            src="/logos/addaroom_full_logo.svg?v=2"
            alt="AddaRoom"
            width={current.fullWidth}
            height={current.height}
            className="logo-light logo-light--full object-contain"
            style={{ width: current.fullWidth, height: current.height }}
            priority
            unoptimized
          />
          <Image
            src="/logos/addaroom_full_logo_dark.svg?v=2"
            alt="AddaRoom"
            width={current.fullWidth}
            height={current.height}
            className="logo-dark hidden object-contain transition-transform duration-300 group-hover:scale-[1.03] sm:block"
            style={{ width: current.fullWidth, height: current.height }}
            priority
            unoptimized
          />
        </>
      )}
      {!symbolOnly && (
        <div className="flex flex-col min-w-0">
          {!hideBadge && (
            <span className="hidden sm:inline-flex w-fit px-1.5 py-0.5 rounded-full border border-brand/20 bg-brand/10 text-[9px] font-bold uppercase tracking-[.16em] text-brand">
              FOSS
            </span>
          )}
          {withTagline && <span className="text-xs text-gray-400 font-medium truncate">Your Circle. Your Room. Your Adda.</span>}
        </div>
      )}
    </Link>
  );
}

/** Standalone icon mark (loading / splash / empty states), subtle pulse. */
export function BrandMark({ size = 48, pulse = false, className = "" }: { size?: number; pulse?: boolean; className?: string }) {
  return (
    <>
    <Image
      src="/logos/addaroom_icon_mark.svg?v=2"
      alt="AddaRoom"
      width={size}
      height={size}
      className={`logo-light logo-light--mark object-contain ${pulse ? "animate-pulse" : ""} ${className}`}
      style={{ width: size, height: size }}
      unoptimized
    />
    <Image
      src="/logos/addaroom_icon_mark_dark.svg?v=2"
      alt="AddaRoom"
      width={size}
      height={size}
      className={`logo-dark object-contain ${pulse ? "animate-pulse" : ""} ${className}`}
      style={{ width: size, height: size }}
      unoptimized
    />
    </>
  );
}
