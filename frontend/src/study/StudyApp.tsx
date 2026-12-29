import { Route, Routes } from "react-router-dom";

import { CoursePage } from "./course/CoursePage";
import { HomePage } from "./home/HomePage";
import { QuestionPage } from "./homework/QuestionPage";
import { SheetPage } from "./homework/SheetPage";
import { LessonPage } from "./lesson/LessonPage";
import { ContinuePage, ReviewStartPage } from "./pages/GoPages";
import { ReportPage } from "./pages/ReportPage";

/**
 * Study (``/study``): a teacher for anything, one thing at a time. A built-in
 * app with its own tables (``backend/app/study``).
 *
 *   /study                               today's lesson, and what else there is
 *   /study/new(?title=)                  the same, with a new subject open
 *   /study/:subjectId                    a course: the plan, and changing it
 *   /study/:subjectId/learn/:sessionId   the lesson
 *   /study/:subjectId/continue           start or pick up the next lesson (notifications, Today, widgets)
 *   /study/:subjectId/report             what I've learned
 *   /study/sheet/:sheetId                homework
 *   /study/sheet/:sheetId/:questionId    one question of it
 *   /study/review(/:sessionId)           what is back, across subjects
 *   /study/:subjectId/review             what is back in one
 */
export function StudyApp() {
  return (
    <Routes>
      <Route index element={<HomePage />} />
      <Route path="new" element={<HomePage />} />
      <Route path="review" element={<ReviewStartPage />} />
      <Route path="review/:sessionId" element={<LessonPage />} />
      <Route path="sheet/:sheetId" element={<SheetPage />} />
      <Route path="sheet/:sheetId/:questionId" element={<QuestionPage />} />
      <Route path=":subjectId" element={<CoursePage />} />
      <Route path=":subjectId/learn/:sessionId" element={<LessonPage />} />
      <Route path=":subjectId/continue" element={<ContinuePage />} />
      <Route path=":subjectId/review" element={<ReviewStartPage />} />
      <Route path=":subjectId/report" element={<ReportPage />} />
      <Route path="*" element={<HomePage />} />
    </Routes>
  );
}
