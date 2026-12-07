import { expect, it } from "vitest";
import { APP_NAME } from "./index.js";

it("scaffold smoke test", () => {
  expect(APP_NAME).toBe("auto-connect");
});
