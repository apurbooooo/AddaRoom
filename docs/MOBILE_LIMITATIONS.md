# Mobile Browser Capabilities & Honest Fallbacks

Mobile responsiveness is a first-class priority in AddaRoom. However, web browsers on mobile platforms operate under OS-level sandboxes and restrictions.

---

## Screen Sharing Support Matrix

| Platform / Browser | Screen Capture Support | System Audio Support | Fallback Behavior |
|--------------------|------------------------|----------------------|-------------------|
| **Desktop (Chrome, Edge, Brave)** | Full (Screen, Window, Tab) | Full (Tab & System) | None needed (requested up to 1080p 60fps) |
| **Desktop (Firefox, Safari)** | Full (Screen, Window) | Limited by OS | Standard capture |
| **Android (Chrome 107+)** | Screen capture where the browser exposes it | Mic only / restricted | Runtime detected; share if supported, otherwise a clear message |
| **iOS (Safari / WebKit)** | Unsupported in WebKit | Unsupported | Notified with friendly toast; can watch other screens & talk |
| **iOS (Chrome / Firefox)** | Unsupported (uses WebKit) | Unsupported | Notified with friendly toast; can watch other screens & talk |

Actual capture resolution/FPS depend on device, browser, and network; presets are requests, not guarantees.

---

## Technical Reasoning

- **Apple iOS / iPadOS**: Apple does not expose `navigator.mediaDevices.getDisplayMedia` in WebKit browsers for security reasons. Screen recording on iOS requires native app compilation with an `RPBroadcastSampleHandler` extension.
- **Audio Capture on Android**: Mobile Chrome supports capturing the visual screen surface, but restricts arbitrary system audio loopback to prevent eavesdropping.

## AddaRoom's Implementation

1. **Runtime feature detection**, rather than fragile user-agent checks:
   ```ts
   navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function"
   ```
2. **Honest fallbacks**: if a user on an unsupported mobile browser clicks screen share, a non-blocking toast informs them:
   > *"Screen sharing is not supported by your mobile browser. You can still talk, view shared screens, and chat!"*
3. **Viewer experience**: mobile viewers can watch desktop screen shares with the floating chat overlay, fullscreen mode, and touch controls.
4. **Devices & stats on mobile**: camera/microphone can be picked in the pre-join preview, the microphone can be switched in-room, and a camera-flip control is offered where multiple cameras exist. Network stats show RTT and, where the browser exposes them, packet loss/jitter/bitrate/resolution/FPS. Krisp noise cancellation lazy-loads and reports unsupported/failed states honestly instead of pretending to be on.
