import { AxiosError, type AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";

import { studyError } from "@/api/study";

function failed(status: number, data: unknown): AxiosError {
  return new AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, { status, data } as AxiosResponse);
}

describe("studyError", () => {
  it("says it plainly when whatever stands in front of Promptly got no answer", () => {
    const tunnel = "The origin web server returned an invalid or incomplete response to Cloudflare. This typically indicates the origin is overloaded or misconfigured.";
    for (const status of [502, 503, 504, 520, 524]) {
      const err = studyError(failed(status, { detail: tunnel }));
      expect(err.code).toBe("server");
      expect(err.message).toBe("Promptly didn't answer just then. Nothing is lost: try again in a moment.");
    }
    expect(studyError(failed(502, "<html>Bad gateway</html>")).code).toBe("server");
  });

  it("still gives Study's own words for its own errors", () => {
    expect(studyError(failed(409, { detail: { code: "answered", message: "That step has already been answered." } }))).toMatchObject({ code: "answered", status: 409 });
    expect(studyError(failed(503, { detail: { code: "model", message: "The model couldn't be reached." } })).message).toBe("The model couldn't be reached.");
  });
});
