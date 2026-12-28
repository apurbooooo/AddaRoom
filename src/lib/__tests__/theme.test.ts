import { describe, expect, it } from "vitest";
import { resolveTheme, THEME_INIT_SCRIPT, THEME_STORAGE_KEY } from "@/lib/theme";

describe("theme", () => {
  it("defaults to the original dark design", () => {
    expect(resolveTheme(null)).toBe("dark");
    expect(resolveTheme("dark")).toBe("dark");
    expect(resolveTheme("garbage")).toBe("dark");
  });
  it("only explicit light switches", () => {
    expect(resolveTheme("light")).toBe("light");
  });
  it("init script reads the same storage key", () => {
    expect(THEME_INIT_SCRIPT).toContain(THEME_STORAGE_KEY);
    expect(THEME_INIT_SCRIPT).toContain('"light"');
  });
});
