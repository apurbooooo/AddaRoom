import { describe, expect, it } from "vitest";
import { parseRoomCodeFromQr } from "../qr-scan";

describe("parseRoomCodeFromQr", () => {
  it("accepts a bare room code", () => {
    expect(parseRoomCodeFromQr("a1b2c-d3e4f")).toBe("a1b2c-d3e4f");
    expect(parseRoomCodeFromQr("  A1B2C-D3E4F ")).toBe("a1b2c-d3e4f");
  });

  it("accepts join and room URLs from any host", () => {
    expect(parseRoomCodeFromQr("https://adda-room-gtg.vercel.app/join/a1b2c-d3e4f")).toBe("a1b2c-d3e4f");
    expect(parseRoomCodeFromQr("https://preview.example.com/room/xyz12-ab345?x=1")).toBe("xyz12-ab345");
    expect(parseRoomCodeFromQr("http://localhost:3000/join/ABC12-DEF34")).toBe("abc12-def34");
  });

  it("rejects non-AddaRoom payloads", () => {
    expect(parseRoomCodeFromQr("")).toBeNull();
    expect(parseRoomCodeFromQr("hello world")).toBeNull();
    expect(parseRoomCodeFromQr("https://example.com/some/page")).toBeNull();
    expect(parseRoomCodeFromQr("https://example.com/join/not-a-code")).toBeNull();
    expect(parseRoomCodeFromQr("WIFI:T:WPA;S:home;P:secret;;")).toBeNull();
    expect(parseRoomCodeFromQr("javascript:alert(1)")).toBeNull();
  });
});
