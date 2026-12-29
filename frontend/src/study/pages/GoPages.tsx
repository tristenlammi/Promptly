import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { studyApi, studyError } from "@/api/study";
import { Button } from "@/components/shared/Button";

import { Thinking, Trouble } from "../ui/bits";
import "../study.css";

/*
 * Addresses that only exist to be opened from a notification, the Today card,
 * a widget or a button: they start (or pick up) the sitting and hand over to
 * the lesson.
 *
 *   /study/review                 what is back, across every subject
 *   /study/:subjectId/review      what is back in one subject
 *   /study/:subjectId/continue    the next lesson in one subject
 */

function Starting({ go, back }: { go: () => Promise<string>; back: string }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    go()
      .then((to) => navigate(to, { replace: true }))
      .catch((e) => setError(studyError(e).message));
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="study grid h-full flex-1 content-center justify-items-center">
      {error ? (
        <div data-testid="study-go-error">
          <Trouble
            text={error}
            action={
              <Button variant="primary" onClick={() => navigate(back, { replace: true })}>
                Back to Study
              </Button>
            }
          />
        </div>
      ) : (
        <Thinking label="Getting your lesson" />
      )}
    </div>
  );
}

/** ``/study/review`` and ``/study/:subjectId/review``. */
export function ReviewStartPage() {
  const { subjectId } = useParams();
  return (
    <Starting
      back={subjectId ? `/study/${subjectId}` : "/study"}
      go={async () => {
        const se = await studyApi.startReview(subjectId);
        return subjectId ? `/study/${subjectId}/learn/${se.id}` : `/study/review/${se.id}`;
      }}
    />
  );
}

/** ``/study/:subjectId/continue``. */
export function ContinuePage() {
  const { subjectId = "" } = useParams();
  return (
    <Starting
      back={`/study/${subjectId}`}
      go={async () => {
        const se = await studyApi.startSession(subjectId, {});
        return `/study/${subjectId}/learn/${se.id}`;
      }}
    />
  );
}
