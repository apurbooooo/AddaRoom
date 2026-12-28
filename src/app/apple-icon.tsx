import { ImageResponse } from "next/og";

// iOS ignores SVG apple-touch-icons, and binary PNGs cannot go through
// our push pipeline — so render the app icon (same shapes/colors as
// public/logos/addaroom_app_icon.svg) to PNG at request/build time.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 512"
        width="180"
        height="180"
      >
        <rect width="512" height="512" fill="#143D44" />
        <g transform="translate(88, 86) scale(1.4)">
          <path
            d="M 38 206 L 38 112 A 82 82 0 0 1 202 112 L 202 206 L 166 206 L 166 112 A 46 46 0 0 0 74 112 L 74 206 Z"
            fill="#E05A47"
          />
          <path
            d="M 88 206 L 88 112 A 32 32 0 0 1 152 112 L 152 184 L 88 206 Z"
            fill="#F6F4EF"
          />
          <path
            d="M 103 116 C 103 108 109 102 117 102 L 125 102 C 133 102 139 108 139 116 L 139 124 C 139 132 133 138 125 138 L 116 138 L 106 147 L 108 136 C 105 133 103 129 103 124 Z"
            fill="#143D44"
          />
        </g>
      </svg>
    ),
    { ...size },
  );
}
