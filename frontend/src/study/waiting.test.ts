import { AxiosError, type AxiosResponse } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { studyApi, type AnswerReply, type NextReply } from "@/api/study";

import { nextStep, sendAnswer } from "./waiting";

const fail = (status: number, data?: unknown) =>
  status ? new AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, { status, data } as AxiosResponse) : new AxiosError("Network Error", "ERR_NETWORK");
const reply = (status: "pending" | "answered", marking: "marking" | null = null) =>
  ({ step: { id: "s", status, marking: marking && { state: marking, message: null } }, changes: [] }) as unknown as AnswerReply;
const alive = () => true;

/** Run ``p`` to its end with the clock hurried along. */
async function hurry<T>(p: Promise<T>): Promise<T> {
  p.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(400_000);
  return p;
}

describe("waiting on the teacher", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps asking while an answer is being marked, through a restart", async () => {
    const send = vi.spyOn(studyApi, "answer").mockResolvedValue(reply("pending", "marking"));
    const ask = vi.spyOn(studyApi, "marking").mockResolvedValueOnce(reply("pending", "marking")).mockRejectedValueOnce(fail(502)).mockRejectedValueOnce(fail(0)).mockResolvedValueOnce(reply("answered"));
    expect((await hurry(sendAnswer("s", {}, null, alive))).step.status).toBe("answered");
    expect(send).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("finds the result when only the reply was lost", async () => {
    vi.spyOn(studyApi, "marking").mockResolvedValue(reply("answered"));
    for (const lost of [fail(524), fail(0), fail(409, { detail: { code: "answered", message: "Already answered." } })]) {
      vi.spyOn(studyApi, "answer").mockRejectedValueOnce(lost);
      expect((await hurry(sendAnswer("s", {}, null, alive))).step.status).toBe("answered");
    }
  });

  it("says so when the answer never arrived, or couldn't be marked", async () => {
    const lost = fail(0);
    vi.spyOn(studyApi, "answer").mockRejectedValueOnce(lost);
    const ask = vi.spyOn(studyApi, "marking").mockResolvedValueOnce(reply("pending"));
    await expect(hurry(sendAnswer("s", {}, null, alive))).rejects.toBe(lost);

    vi.spyOn(studyApi, "answer").mockResolvedValueOnce(reply("pending", "marking"));
    const failed = fail(503, { detail: { code: "model_failed", message: "The teacher couldn't answer." } });
    ask.mockReset().mockRejectedValueOnce(failed);
    await expect(hurry(sendAnswer("s", {}, null, alive))).rejects.toBe(failed);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("asks again for a step still being written, and stops when the page is gone", async () => {
    const next = vi.spyOn(studyApi, "next").mockResolvedValueOnce({ preparing: true } as NextReply).mockResolvedValue({ done: true } as NextReply);
    expect((await hurry(nextStep("l", alive))).done).toBe(true);
    expect(next).toHaveBeenCalledTimes(2);

    next.mockReset().mockResolvedValue({ preparing: true } as NextReply);
    await hurry(nextStep("l", () => false));
    expect(next).toHaveBeenCalledTimes(1);
  });
});
