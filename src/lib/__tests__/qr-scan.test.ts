import { describe, expect, it } from "vitest";
import { parseRoomCodeFromQr } from "../qr-scan";

describe("parseRoomCodeFromQr", () => {
  it("accepts a bare room code", () => {
    expect(parseRoomCodeFromQr("kap-729")).toBe("kap-729");
    expect(parseRoomCodeFromQr("  KAP-729 ")).toBe("kap-729");
    expect(parseRoomCodeFromQr("zdss3-tc5dj")).toBe("zdss3-tc5dj"); // legacy
  });

  it("accepts join and room URLs from any host", () => {
    expect(parseRoomCodeFromQr("https://adda-room-gtg.vercel.app/join/kap-729")).toBe("kap-729");
    expect(parseRoomCodeFromQr("https://preview.example.com/room/xyz23-ab345?x=1")).toBe("xyz23-ab345");
    expect(parseRoomCodeFromQr("http://localhost:3000/join/ABC23-DEF34")).toBe("abc23-def34");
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
