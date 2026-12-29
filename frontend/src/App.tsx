import { Suspense, useEffect, useRef } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";

import { AppLayout } from "@/components/layout/AppLayout";
import { useIsMobile } from "@/hooks/useIsMobile";
import { PromptlyNavDrawer } from "@/components/layout/PromptlyNavDrawer";
import { isOwnAppWindow } from "@/lib/appLaunch";
import { ToastViewport } from "@/components/shared/ToastViewport";
import { UpdateBanner } from "@/components/layout/UpdateBanner";
import { ConfirmHost } from "@/components/shared/ConfirmDialog";
import { PromptHost } from "@/components/shared/PromptDialog";
import { ChatPage } from "@/pages/ChatPage";
import { LoginPage } from "@/pages/LoginPage";
import { ForgotPasswordPage, ResetPasswordPage } from "@/pages/PasswordResetPages";
import { MfaEnrollPage } from "@/pages/MfaEnrollPage";
import { MfaVerifyPage } from "@/pages/MfaVerifyPage";
import { SetupPage, setupInProgress, singleSetupStep } from "@/pages/SetupPage";
import { ForcePasswordChangePage } from "@/pages/ForcePasswordChangePage";
import { useAuthBootstrap } from "@/hooks/useAuthBootstrap";
import { rememberReturnTo, takeReturnTo } from "@/lib/returnTo";
import { noteSignedInUser } from "@/lib/session";
import { adoptBrowserTimezone } from "@/lib/timezone";
import { useDrivePwaManifest } from "@/hooks/useDrivePwaManifest";
import { useAuthStore } from "@/store/authStore";
import { useModelStore } from "@/store/modelStore";
import { applyTheme } from "@/store/themeStore";
import { takeUp } from "@/theme/choose";
import { lazyWithRetry } from "@/utils/lazyWithRetry";
import { partsPageEnabled, voiceHarnessEnabled } from "@/pages/dev/flags";
import { useDesktopApp } from "@/hooks/useDesktopApp";
import { VoiceRoot } from "@/rtc/ui/VoiceRoot";
import { ProjectsHost } from "@/projects/ProjectsHost";
import { CallRoot } from "@/rtc/call/ui/CallRoot";
import { desktopInfoNow } from "@/lib/desktop";
import { openInNewTab, useKeepVoiceForPasswords, voiceIsLive } from "@/rtc/voice/keepVoice";
import { useUIStore } from "@/store/uiStore";

// Route-level code splitting. Every page used to be imported eagerly,
// so opening a chat downloaded the admin console, the automations flow
// editor and the whole Drive surface first — a 2.4 MB entry chunk to
// render a text box. These load on first navigation instead; the
// Suspense boundary lives in AppLayout so the sidebar stays put.
//
// ``lazyWithRetry`` (not bare ``React.lazy``) because a redeploy under
// an open tab invalidates the hashed chunk names a stale page points
// at; it recovers with a one-time reload instead of a blank screen.
const AccountSecurityPage = lazyWithRetry(
  () => import("@/pages/AccountSecurityPage").then((m) => ({ default: m.AccountSecurityPage })),
  "AccountSecurityPage"
);
const AdminPage = lazyWithRetry(
  () => import("@/pages/AdminPage").then((m) => ({ default: m.AdminPage })),
  "AdminPage"
);
const ArchivePage = lazyWithRetry(
  () => import("@/pages/ArchivePage").then((m) => ({ default: m.ArchivePage })),
  "ArchivePage"
);
const FilesPage = lazyWithRetry(
  () => import("@/pages/FilesPage").then((m) => ({ default: m.FilesPage })),
  "FilesPage"
);
const SharedWithMePage = lazyWithRetry(
  () => import("@/pages/FilesPage").then((m) => ({ default: m.SharedWithMePage })),
  "SharedWithMePage"
);
const HomePage = lazyWithRetry(
  () => import("@/home/HomePage").then((m) => ({ default: m.HomePage })),
  "HomePage"
);
const HomeAutomationPage = lazyWithRetry(
  () => import("@/home/automations/HomeAutomationPage").then((m) => ({ default: m.HomeAutomationPage })),
  "HomeAutomationPage"
);
const DesktopVaultPage = lazyWithRetry(
  () => import("@/pages/DesktopVaultPage").then((m) => ({ default: m.DesktopVaultPage })),
  "DesktopVaultPage"
);
const StartPage = lazyWithRetry(
  () => import("@/pages/StartPage").then((m) => ({ default: m.StartPage })),
  "StartPage"
);
const TodayPage = lazyWithRetry(
  () => import("@/pages/TodayPage").then((m) => ({ default: m.TodayPage })),
  "TodayPage"
);
const TagsPage = lazyWithRetry(
  () => import("@/pages/TagsPage").then((m) => ({ default: m.TagsPage })),
  "TagsPage"
);
const TagPage = lazyWithRetry(
  () => import("@/pages/TagsPage").then((m) => ({ default: m.TagPage })),
  "TagPage"
);
const PlacesPage = lazyWithRetry(
  () => import("@/pages/PlacesPage").then((m) => ({ default: m.PlacesPage })),
  "PlacesPage"
);
const PersonHubPage = lazyWithRetry(
  () => import("@/pages/PersonHubPage").then((m) => ({ default: m.PersonHubPage })),
  "PersonHubPage"
);
const RecentFilesPage = lazyWithRetry(
  () => import("@/pages/RecentFilesPage").then((m) => ({ default: m.RecentFilesPage })),
  "RecentFilesPage"
);
const SearchResultsPage = lazyWithRetry(
  () => import("@/pages/SearchResultsPage").then((m) => ({ default: m.SearchResultsPage })),
  "SearchResultsPage"
);
const FilesShell = lazyWithRetry(
  () => import("@/components/files/FilesShell").then((m) => ({ default: m.FilesShell })),
  "FilesShell"
);
const PhotosShell = lazyWithRetry(
  () => import("@/components/photos/PhotosShell").then((m) => ({ default: m.PhotosShell })),
  "PhotosShell"
);
const PhotosPage = lazyWithRetry(
  () => import("@/pages/PhotosPage").then((m) => ({ default: m.PhotosPage })),
  "PhotosPage"
);
const PhotoAlbumsPage = lazyWithRetry(
  () => import("@/pages/PhotoAlbumsPage").then((m) => ({ default: m.PhotoAlbumsPage })),
  "PhotoAlbumsPage"
);
const PeoplePage = lazyWithRetry(
  () => import("@/pages/PeoplePage").then((m) => ({ default: m.PeoplePage })),
  "PeoplePage"
);
const PersonPage = lazyWithRetry(
  () => import("@/pages/PeoplePage").then((m) => ({ default: m.PersonPage })),
  "PersonPage"
);
const PhotoSearchPage = lazyWithRetry(
  () => import("@/pages/PhotoSearchPage").then((m) => ({ default: m.PhotoSearchPage })),
  "PhotoSearchPage"
);
const PhotoPlacesPage = lazyWithRetry(
  () => import("@/pages/PhotoPlacesPage").then((m) => ({ default: m.PhotoPlacesPage })),
  "PhotoPlacesPage"
);
const PhotoCleanupPage = lazyWithRetry(
  () => import("@/pages/PhotoCleanupPage").then((m) => ({ default: m.PhotoCleanupPage })),
  "PhotoCleanupPage"
);
const PhotoSetupPage = lazyWithRetry(
  () => import("@/pages/PhotoSetupPage").then((m) => ({ default: m.PhotoSetupPage })),
  "PhotoSetupPage"
);
const PhotoMapPage = lazyWithRetry(
  () => import("@/pages/PhotoMapPage").then((m) => ({ default: m.PhotoMapPage })),
  "PhotoMapPage"
);
const MemoryPage = lazyWithRetry(
  () => import("@/pages/MemoryPage").then((m) => ({ default: m.MemoryPage })),
  "MemoryPage"
);
const PhotoAlbumPage = lazyWithRetry(
  () => import("@/pages/PhotoAlbumsPage").then((m) => ({ default: m.PhotoAlbumPage })),
  "PhotoAlbumPage"
);
const ImportsPage = lazyWithRetry(
  () => import("@/pages/ImportPage").then((m) => ({ default: m.ImportsPage })),
  "ImportsPage"
);
const ImportJobPage = lazyWithRetry(
  () => import("@/pages/ImportPage").then((m) => ({ default: m.ImportJobPage })),
  "ImportJobPage"
);
const FilesHomePage = lazyWithRetry(
  () => import("@/pages/FilesHomePage").then((m) => ({ default: m.FilesHomePage })),
  "FilesHomePage"
);
const WorkspaceDrivePage = lazyWithRetry(
  () => import("@/pages/WorkspaceDrivePage").then((m) => ({ default: m.WorkspaceDrivePage })),
  "WorkspaceDrivePage"
);
const WorkspaceDrivesIndexPage = lazyWithRetry(
  () => import("@/pages/WorkspaceDrivePage").then((m) => ({ default: m.WorkspaceDrivesIndexPage })),
  "WorkspaceDrivesIndexPage"
);
const FileDeepLinkPage = lazyWithRetry(
  () => import("@/pages/FileDeepLinkPage").then((m) => ({ default: m.FileDeepLinkPage })),
  "FileDeepLinkPage"
);
const LinkRedirectPage = lazyWithRetry(
  () => import("@/pages/LinkRedirectPage").then((m) => ({ default: m.LinkRedirectPage })),
  "LinkRedirectPage"
);
const OfficeEditorPage = lazyWithRetry(
  () => import("@/pages/OfficeEditorPage").then((m) => ({ default: m.OfficeEditorPage })),
  "OfficeEditorPage"
);
// Forms: the builder and the Forms home.
const FormBuilderPage = lazyWithRetry(
  () => import("@/pages/FormBuilderPage").then((m) => ({ default: m.FormBuilderPage })),
  "FormBuilderPage"
);
const FormsHomePage = lazyWithRetry(
  () => import("@/pages/FormsHomePage").then((m) => ({ default: m.FormsHomePage })),
  "FormsHomePage"
);
// Study: an AI teacher for any subject (subjects, the map, the lesson player).
const StudyApp = lazyWithRetry(
  () => import("@/study/StudyApp").then((m) => ({ default: m.StudyApp })),
  "StudyApp"
);
// Clock: timers, alarms, a stopwatch and other places' time.
const ClockApp = lazyWithRetry(() => import("@/clock/ClockApp").then((m) => ({ default: m.ClockApp })), "ClockApp");
// Rings the timers started in this browser, whatever page is open.
const ClockRinger = lazyWithRetry(() => import("@/clock/Ringer"), "ClockRinger");
const SyncLandingPage = lazyWithRetry(
  () => import("@/pages/SyncLandingPage").then((m) => ({ default: m.SyncLandingPage })),
  "SyncLandingPage"
);
// An emailed calendar invitation's answer page — public, no sign-in.
// Forms (WP-F1.3): answering a form from its link — signed in or not.
const FormAnswerPage = lazyWithRetry(
  () => import("@/pages/FormAnswerPage").then((m) => ({ default: m.FormAnswerPage })),
  "FormAnswerPage"
);
// Joining with an invite, and getting set up afterwards (join/).
const JoinPage = lazyWithRetry(() => import("@/join/JoinPage").then((m) => ({ default: m.JoinPage })), "JoinPage");
const SetupPages = lazyWithRetry(() => import("@/join/SetupPages").then((m) => ({ default: m.SetupPages })), "SetupPages");
const CalendarAnswerPage = lazyWithRetry(
  () => import("@/pages/CalendarAnswerPage").then((m) => ({ default: m.CalendarAnswerPage })),
  "CalendarAnswerPage"
);
const ItemPage = lazyWithRetry(() => import("@/items/ItemPage").then((m) => ({ default: m.ItemPage })), "ItemPage");
const ItemAppPage = lazyWithRetry(
  () => import("@/items/ItemAppPage").then((m) => ({ default: m.ItemAppPage })),
  "ItemAppPage"
);
const AppsPage = lazyWithRetry(() => import("@/items/AppsPage").then((m) => ({ default: m.AppsPage })), "AppsPage");
const AppLaunch = lazyWithRetry(() => import("@/items/AppsPage").then((m) => ({ default: m.AppLaunch })), "AppLaunch");
const AppOpen = lazyWithRetry(() => import("@/items/AppsPage").then((m) => ({ default: m.AppOpen })), "AppOpen");
const InstallAppsPage = lazyWithRetry(() => import("@/items/InstallAppsPage").then((m) => ({ default: m.InstallAppsPage })), "InstallAppsPage");
const ItemStorePage = lazyWithRetry(
  () => import("@/items/StorePage").then((m) => ({ default: m.StorePage })),
  "ItemStorePage"
);
const FilesDevicesPage = lazyWithRetry(
  () => import("@/pages/FilesDevicesPage").then((m) => ({ default: m.FilesDevicesPage })),
  "FilesDevicesPage"
);
const ShareLinkLandingPage = lazyWithRetry(
  () => import("@/pages/ShareLinkLandingPage").then((m) => ({ default: m.ShareLinkLandingPage })),
  "ShareLinkLandingPage"
);
const RoomsUploadsPage = lazyWithRetry(
  () => import("@/pages/RoomsUploadsPage").then((m) => ({ default: m.RoomsUploadsPage })),
  "RoomsUploadsPage"
);
const StarredFilesPage = lazyWithRetry(
  () => import("@/pages/StarredFilesPage").then((m) => ({ default: m.StarredFilesPage })),
  "StarredFilesPage"
);
/** ``/tasks`` and ``/tasks/:id`` → ``/automations…``, keeping the query and hash. */
function AutomationsRedirect() {
  const { id } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: id ? `/automations/${encodeURIComponent(id)}` : "/automations", search, hash }} replace />;
}

const TaskDetailPage = lazyWithRetry(
  () => import("@/pages/TaskDetailPage").then((m) => ({ default: m.TaskDetailPage })),
  "TaskDetailPage"
);
const TasksPage = lazyWithRetry(
  () => import("@/pages/TasksPage").then((m) => ({ default: m.TasksPage })),
  "TasksPage"
);
const SharedLinksPage = lazyWithRetry(
  () => import("@/pages/SharedLinksPage").then((m) => ({ default: m.SharedLinksPage })),
  "SharedLinksPage"
);
const TrashPage = lazyWithRetry(
  () => import("@/pages/TrashPage").then((m) => ({ default: m.TrashPage })),
  "TrashPage"
);
const UnifiedTrashPage = lazyWithRetry(
  () => import("@/pages/UnifiedTrashPage").then((m) => ({ default: m.UnifiedTrashPage })),
  "UnifiedTrashPage"
);
const WorkspaceDetailPage = lazyWithRetry(
  () => import("@/pages/WorkspaceDetailPage").then((m) => ({ default: m.WorkspaceDetailPage })),
  "WorkspaceDetailPage"
);
const WorkspacesPage = lazyWithRetry(
  () => import("@/pages/WorkspacesPage").then((m) => ({ default: m.WorkspacesPage })),
  "WorkspacesPage"
);

// Calls WP-V3: the voice engine's developer harness (dev builds, or with
// localStorage "promptly.dev" = "voice").
const VoiceHarnessPage = lazyWithRetry(() => import("@/pages/dev/VoiceHarnessPage"), "VoiceHarnessPage");

// Every shared part in every state, for who builds screens (dev builds, or
// with localStorage "promptly.dev" = "parts").
const PartsPage = lazyWithRetry(() => import("@/pages/dev/PartsPage"), "PartsPage");

const RoomsApp = lazyWithRetry(
  () => import("@/rooms/RoomsApp").then((m) => ({ default: m.RoomsApp })),
  "RoomsApp"
);

/** Rooms on its own only as the installed Rooms app. Anywhere else (a
 *  browser tab, the installed Promptly window) it's inside Promptly: in its
 *  layout on a big screen, and full screen with Promptly's menu on a phone. */
function RoomsGate() {
  const isMobile = useIsMobile();
  if (isOwnAppWindow("rooms")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <RoomsApp />
      </Suspense>
    );
  }
  if (isMobile) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <RoomsApp promptlyNav />
        <PromptlyNavDrawer />
      </Suspense>
    );
  }
  return <AppLayout />;
}

const PorchApp = lazyWithRetry(
  () => import("@/porch/PorchApp").then((m) => ({ default: m.PorchApp })),
  "PorchApp"
);

/** Porch on its own only as the installed Porch app. Anywhere else (a
 *  browser tab, the installed Promptly window) it's inside Promptly: in its
 *  layout on a big screen, and full screen with Promptly's menu on a phone. */
function PorchGate() {
  const isMobile = useIsMobile();
  if (isOwnAppWindow("porch")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <PorchApp />
      </Suspense>
    );
  }
  if (isMobile) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <PorchApp promptlyNav />
        <PromptlyNavDrawer />
      </Suspense>
    );
  }
  return <AppLayout />;
}

const CalendarApp = lazyWithRetry(
  () => import("@/calendar/CalendarApp").then((m) => ({ default: m.CalendarApp })),
  "CalendarApp"
);

const MapsApp = lazyWithRetry(
  () => import("@/maps/MapsApp").then((m) => ({ default: m.MapsApp })),
  "MapsApp"
);

/** Maps fills the screen on a phone (with Promptly's menu, unless it's the
 *  installed Maps app) and as an installed app; on a big screen inside
 *  Promptly it sits in Promptly's layout. */
function MapsGate() {
  const isMobile = useIsMobile();
  if (isOwnAppWindow("maps")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <MapsApp />
      </Suspense>
    );
  }
  if (isMobile) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <MapsApp promptlyNav />
        <PromptlyNavDrawer />
      </Suspense>
    );
  }
  return <AppLayout />;
}

/** A full page load, so the vault never runs in the main app's document.
 *  In a voice call that load would end the call, so the vault opens in a
 *  new tab and this one goes back to where it was (rtc/voice/keepVoice.ts). */
function LeaveForPasswords() {
  const navigate = useNavigate();
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return; // StrictMode runs this twice: one tab
    // In the Windows app the vault is the app's own, inside Promptly.
    if (desktopInfoNow()?.vault && /^\/passwords\/?$/.test(window.location.pathname)) {
      done.current = true;
      navigate(`/vault${window.location.hash}`, { replace: true });
      return;
    }
    done.current = true;
    const here = window.location.pathname + window.location.search + window.location.hash;
    if (voiceIsLive() && openInNewTab(here)) {
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (idx > 0) navigate(-1);
      else navigate("/", { replace: true });
      return;
    }
    window.location.replace(here);
  }, [navigate]);
  return <FullScreenLoading />;
}

const closeMobileNav = () => useUIStore.getState().closeMobileNav();

const MailApp = lazyWithRetry(
  () => import("@/mail/MailApp").then((m) => ({ default: m.MailApp })),
  "MailApp"
);

/** Mail sits inside Promptly's layout; only the installed Mail app shows
 *  it on its own. */
function MailGate() {
  if (isOwnAppWindow("mail")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <div className="h-[100dvh]"><MailApp /></div>
      </Suspense>
    );
  }
  return <AppLayout />;
}

/** Calendar sits inside Promptly's layout (desktop and phone browsers);
 *  only the installed Calendar app shows it on its own. */
function CalendarGate() {
  if (isOwnAppWindow("calendar")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <CalendarApp />
      </Suspense>
    );
  }
  return <AppLayout />;
}

// Promptly Notes (Keep-style notes and lists).
const NotesApp = lazyWithRetry(
  () => import("@/notes/NotesApp").then((m) => ({ default: m.NotesApp })),
  "NotesApp"
);

/** Notes sits inside Promptly's layout; only the installed Notes app shows
 *  it on its own. */
function NotesGate() {
  if (isOwnAppWindow("notes")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <NotesApp />
      </Suspense>
    );
  }
  return <AppLayout />;
}

/** Study sits inside Promptly's layout; only the installed Study app (its
 *  own PWA, or the P Study icon on Android) shows it on its own. */
function StudyGate() {
  if (isOwnAppWindow("study")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <div className="study-own flex h-[100dvh] min-h-0 flex-col bg-[var(--bg)]">
          <StudyApp />
        </div>
      </Suspense>
    );
  }
  return <AppLayout />;
}

const PhotosAppShell = lazyWithRetry(
  () => import("@/components/photos/PhotosAppShell").then((m) => ({ default: m.PhotosAppShell })),
  "PhotosAppShell"
);
const PhotosInPromptly = lazyWithRetry(
  () => import("@/components/photos/PhotosAppShell").then((m) => ({ default: m.PhotosInPromptly })),
  "PhotosInPromptly"
);

/** ``/photos``: on its own only as the installed Photos app; anywhere else
 *  the same pages inside Promptly's layout (the address, and so the Photos
 *  install, stay). */
function PhotosGate() {
  if (isOwnAppWindow("photos")) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <PhotosAppShell />
      </Suspense>
    );
  }
  return (
    <AppLayout>
      <PhotosInPromptly />
    </AppLayout>
  );
}

/** ``/app/<file>/``: an Item Store app on its own only when this window is
 *  that installed app; opened from inside Promptly it keeps the layout. */
function ItemAppGate() {
  const { pathname } = useLocation();
  const key = /^\/app\/([^/]+)/.exec(pathname)?.[1];
  if (key && isOwnAppWindow(`app:${key}`)) {
    return (
      <Suspense fallback={<FullScreenLoading />}>
        <ItemAppPage />
      </Suspense>
    );
  }
  return (
    <AppLayout>
      <ItemAppPage inPromptly />
    </AppLayout>
  );
}

/** The Photos pages, relative to wherever Photos is mounted —
 *  ``/files/photos`` (inside Files) or ``/photos`` (the standalone app).
 *  Links inside them come from ``usePhotosPath()``. */
function photoPageRoutes() {
  return (
    <>
      <Route index element={<PhotosPage />} />
      <Route path="search" element={<PhotoSearchPage />} />
      <Route path="people" element={<PeoplePage />} />
      <Route path="people/:personId" element={<PersonPage />} />
      <Route path="albums" element={<PhotoAlbumsPage />} />
      <Route path="albums/:albumId" element={<PhotoAlbumPage />} />
      <Route path="memories/:memoryId" element={<MemoryPage />} />
      <Route path="setup" element={<PhotoSetupPage />} />
      <Route path="cleanup" element={<PhotoCleanupPage />} />
      <Route path="map" element={<PhotoMapPage />} />
      <Route path="places" element={<PhotoPlacesPage />} />
      <Route path="places/:country" element={<PhotoPlacesPage />} />
      <Route path="places/:country/:placeId" element={<PhotoPlacesPage />} />
    </>
  );
}

/** Full-screen pending state for lazy routes rendered outside AppLayout
 *  (which hosts its own boundary). Matches the auth-bootstrap screen so a
 *  cold load doesn't visibly change shape. */
function FullScreenLoading() {
  return (
    <div className="flex h-[100dvh] w-screen items-center justify-center bg-[var(--bg)] text-sm text-[var(--text-muted)]">
      Loading Promptly...
    </div>
  );
}

/** An admin who left the setup wizard part-way (reload, closed tab) is
 *  taken back to it once, on sign-in. */
function useResumeSetup(status: string) {
  const navigate = useNavigate();
  const location = useLocation();
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");
  useEffect(() => {
    if (status === "authenticated" && isAdmin && setupInProgress() && location.pathname !== "/setup") {
      navigate("/setup", { replace: true });
    }
    // Once per sign-in, not on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, isAdmin]);
}

/** Someone who joined with an invite and hasn't been through the setup pages
 *  yet gets them first when Promptly opens (its default pages only: a link
 *  they followed is kept). Once per opening; "Finish later" ends it. */
function useSetupPagesFirst(status: string) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const first = useAuthStore((s) => s.user?.settings?.joining === "first");
  const taken = useRef(false);
  useEffect(() => {
    if (status !== "authenticated" || !first || taken.current) return;
    if (pathname === "/welcome") taken.current = true;
    else if (["/", "/chat", "/today", "/start"].includes(pathname)) {
      taken.current = true;
      navigate("/welcome", { replace: true });
    }
  }, [status, first, pathname, navigate]);
}

/** /setup once signed in: the wizard where it was left, or one step of it
 *  opened from the "Finish setting up" list (``/setup?step=models``). */
function SetupRoute({ isAdmin }: { isAdmin: boolean }) {
  const location = useLocation();
  const open = isAdmin && (setupInProgress() || singleSetupStep(location.search) !== null);
  return open ? <SetupPage resume /> : <Navigate to="/chat" replace />;
}

/** Send a signed-out visitor to sign in, remembering where they were going
 *  so a link to a chat or file isn't lost (R-102). */
function ToLogin() {
  const location = useLocation();
  rememberReturnTo(location.pathname + location.search + location.hash);
  return <Navigate to="/login" replace />;
}

/** After an SSO round trip (or a reload during sign-in) the app lands on
 *  its default page; take the visitor on to where they were going. */
function useReturnAfterSignIn(status: string) {
  const navigate = useNavigate();
  const location = useLocation();
  const here = location.pathname + location.search + location.hash;
  useEffect(() => {
    if (status !== "authenticated") return;
    const target = takeReturnTo(null);
    if (target && target !== here) navigate(target, { replace: true });
    // Signed in and running: a failed-chunk reload is no longer in progress.
    const t = window.setTimeout(() => {
      try {
        sessionStorage.removeItem("chunk-reload:boundary");
      } catch {
        /* ignore */
      }
    }, 10_000);
    return () => window.clearTimeout(t);
    // Only when sign-in completes, not on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
}

export default function App() {
  useAuthBootstrap();
  // In a voice call, Passwords links open a new tab so the call stays up.
  useKeepVoiceForPasswords(closeMobileNav);
  // Swap the active web manifest on /files* so the browser install
  // prompt targets the standalone "Promptly Files" PWA identity,
  // keeping the main Promptly (chat) install separate.
  useDrivePwaManifest();
  const status = useAuthStore((s) => s.status);
  const atStart = useLocation().pathname === "/start";
  useReturnAfterSignIn(status);
  const mustChangePassword = useAuthStore((s) => !!s.user?.must_change_password);
  useResumeSetup(status);
  useSetupPagesFirst(status);
  const isAdmin = useAuthStore((s) => s.user?.role === "admin");
  // The admin reaches the admin surface.
  const canManageOrg = useAuthStore((s) => s.user?.role === "admin");

  // Keep the model store's "default model" mirror in sync with
  // ``user.settings`` so every new chat starts on the user's preferred
  // model. The settings sub-object is recreated whenever the user
  // changes (login, /me refresh, preferences PATCH), which flips the
  // selector and re-runs this effect — at which point we push the
  // pair into the model store's ``setDefault``.
  // Someone else used this browser last without signing out? Purge their
  // saved drafts and choices before showing anything (R-030).
  const userId = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    if (userId) noteSignedInUser(userId);
  }, [userId]);

  // On a phone whose Promptly app shows notifications itself, Chrome's own
  // subscription stays quiet (and wakes again if the app stops).
  useEffect(() => {
    if (userId) void import("@/lib/androidPush").then((m) => m.syncNativePushCover());
  }, [userId]);

  // Inside Promptly for desktop (nothing happens in a browser): collect this
  // install's notifications, keep the taskbar's unread number, and go where
  // a clicked toast points.
  useDesktopApp(userId);

  // No time zone saved yet: this browser's. The chat's "current time" and
  // the days in Photos for pictures without a zone of their own use it;
  // Account → Personal context can change it.
  const savedZone = useAuthStore((s) => (s.user?.settings as { timezone?: string } | undefined)?.timezone);
  useEffect(() => {
    if (!userId || savedZone) return;
    void adoptBrowserTimezone();
  }, [userId, savedZone]);

  const userSettings = useAuthStore((s) => s.user?.settings);
  useEffect(() => {
    const provider =
      typeof userSettings?.default_provider_id === "string"
        ? userSettings.default_provider_id
        : null;
    const model =
      typeof userSettings?.default_model_id === "string"
        ? userSettings.default_model_id
        : null;
    useModelStore.getState().setDefault(provider, model);
  }, [userSettings]);

  // Also mirror the admin-configured workspace defaults — the default
  // chat model (used as a picker fallback) and the vision relay
  // (used by the composer to soften the "model can't read images"
  // warning when a relay is configured). Fetched once on login (any-
  // role endpoint); failures are swallowed because a non-fatal config
  // read shouldn't gate the chat UI from loading.
  useEffect(() => {
    if (status !== "authenticated") return;
    let cancelled = false;
    (async () => {
      try {
        const { workspaceDefaultsApi } = await import(
          "@/api/workspaceDefaults"
        );
        const data = await workspaceDefaultsApi.get();
        if (cancelled) return;
        const store = useModelStore.getState();
        store.setAdminDefault(
          data.default_chat_provider_id ?? null,
          data.default_chat_model_id ?? null,
        );
        store.setVisionRelay(
          data.vision_relay_provider_id ?? null,
          data.vision_relay_model_id ?? null,
        );
      } catch {
        // No retry — the workspace defaults are a nice-to-have, not
        // load-bearing. The fallback chain still has "first available"
        // beneath it, and the composer's vision warning still works
        // (it just doesn't know about the relay).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status]);

  // Keep the html.dark class in sync with the persisted theme on mount.
  useEffect(() => {
    applyTheme();
  }, []);

  // The theme is the account's: the same on every device.
  const mine = useAuthStore((s) => s.user?.settings);
  const [mode, colours] = [mine?.theme_mode, mine?.theme_colours];
  const known = !!mine;
  useEffect(() => {
    if (known) takeUp({ theme_mode: mode, theme_colours: colours });
  }, [known, mode, colours]);

  // Runtime companion to the manifest's ``orientation: portrait``.
  //
  // Installed PWAs pick up the manifest declaration automatically,
  // but plain browser tabs need an explicit call to the Screen
  // Orientation API. On supporting browsers (Chrome/Edge Android in
  // fullscreen or installed-PWA context) this pins the layout to
  // portrait; on browsers that reject the lock outside fullscreen
  // (most mobile Safari) the call throws and we swallow silently —
  // the manifest still covers the home-screen install path, and a
  // non-installed Safari tab can't be locked from JS anyway.
  useEffect(() => {
    // ``ScreenOrientation.lock`` is defined in the WICG Screen
    // Orientation spec but not yet in lib.dom — we narrow through a
    // minimal structural type so TS doesn't complain.
    type LockableOrientation = ScreenOrientation & {
      lock?: (orientation: "portrait") => Promise<void>;
    };
    const orientation = screen.orientation as LockableOrientation | undefined;
    if (!orientation || typeof orientation.lock !== "function") return;
    // Files is for photos and documents — those rotate (R-211).
    if (window.location.pathname.startsWith("/files")) return;
    try {
      const p = orientation.lock("portrait");
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          /* browser refused (e.g. Safari outside fullscreen) — no-op */
        });
      }
    } catch {
      /* older browsers throw synchronously — no-op */
    }
  }, []);

  if (status === "reconnecting") {
    return (
      <div className="flex h-[100dvh] w-screen flex-col items-center justify-center gap-1 bg-[var(--bg)] text-sm text-[var(--text-muted)]">
        <div className="text-[var(--text)]">Can&apos;t reach Promptly right now.</div>
        <div>It may be restarting after an update. Reconnecting…</div>
      </div>
    );
  }

  if (status === "idle" || status === "loading") {
    return (
      <div className="flex h-[100dvh] w-screen items-center justify-center bg-[var(--bg)] text-sm text-[var(--text-muted)]">
        Loading Promptly...
      </div>
    );
  }

  if (status === "needs_setup") {
    return (
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );
  }

  if (status === "unauthenticated") {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        {/* The landing page itself enforces any password / sign-in
            requirements via the backend, so we let the route
            through without the global redirect-to-login. */}
        <Route
          path="/s/:token"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <ShareLinkLandingPage />
            </Suspense>
          }
        />
        <Route
          path="/sync"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <SyncLandingPage />
            </Suspense>
          }
        />
        <Route
          path="/calendar/answer/:token"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <CalendarAnswerPage />
            </Suspense>
          }
        />
        {/* A form's answer page: people without an account answer link forms. */}
        <Route
          path="/f/:token"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <FormAnswerPage />
            </Suspense>
          }
        />
        {/* An invite, or a phone taking over from the computer. */}
        <Route
          path="/join"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <JoinPage />
            </Suspense>
          }
        />
        <Route path="*" element={<ToLogin />} />
      </Routes>
    );
  }

  // Mid-login MFA challenge — user proved their password but we're
  // still waiting on the second factor. Lock them onto /mfa/verify.
  if (status === "mfa_required") {
    return (
      <Routes>
        <Route path="/mfa/verify" element={<MfaVerifyPage />} />
        <Route path="*" element={<Navigate to="/mfa/verify" replace />} />
      </Routes>
    );
  }

  // Forced enrollment — admin turned on ``mfa_required`` and this
  // user has no method yet. Lock them onto /mfa/enroll until they
  // finish the wizard.
  if (status === "mfa_enrollment_required") {
    return (
      <Routes>
        <Route path="/mfa/enroll" element={<MfaEnrollPage />} />
        <Route path="*" element={<Navigate to="/mfa/enroll" replace />} />
      </Routes>
    );
  }

  if (status === "authenticated" && mustChangePassword) {
    return (
      <Routes>
        <Route path="*" element={<ForcePasswordChangePage />} />
      </Routes>
    );
  }

  const authedApp = (
    <Routes>
      <Route path="/login" element={<Navigate to="/chat" replace />} />
      {/* The wizard resumes where it was left (R-281): a reload after
          step 1 used to drop the admin into the app with steps 2-6 lost. */}
      <Route
        path="/setup"
        element={
          <SetupRoute isAdmin={!!isAdmin} />
        }
      />
      {/* Share-link landing page lives OUTSIDE AppLayout so it has
          no chat sidebar, no auth chrome, and no Promptly-branded
          nav — just the shared file/folder. Mounted above the
          AppLayout block so it wins the route match. */}
      <Route
          path="/s/:token"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <ShareLinkLandingPage />
            </Suspense>
          }
        />
      {/* An app's fixed address (Android launcher icons): opens your copy. */}
      <Route
        path="/app/open/:kind"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <AppOpen />
          </Suspense>
        }
      />
      {/* An item file installed as its own app: no Promptly chrome at all
          there; opened from inside Promptly, in Promptly's layout. */}
      <Route path="/app/:fileId/*" element={<ItemAppGate />} />
      {/* Promptly Photos installed as its own app: the same Photos pages
          as /files/photos, without Promptly's sidebar or the Files rail.
          Opened from inside Promptly, in Promptly's layout. */}
      <Route path="/photos" element={<PhotosGate />}>
        {photoPageRoutes()}
      </Route>
      {/* Promptly Rooms (spaces + messages): on its own on a phone and in
          the installed Rooms app; inside Promptly, with its sidebar, in a
          desktop browser. */}
      <Route path="/rooms" element={<RoomsGate />}>
        <Route index element={<RoomsApp embedded />} />
        <Route path="*" element={<RoomsApp embedded />} />
      </Route>
      {/* A form's answer page (Forms): no Promptly chrome, like the share page. */}
      <Route
        path="/f/:token"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <FormAnswerPage />
          </Suspense>
        }
      />
      {/* Porch: photos and news shared through groups. Its own app on a
          phone and when installed; inside Promptly in a desktop browser. */}
      <Route path="/porch" element={<PorchGate />}>
        <Route index element={<PorchApp embedded />} />
        <Route path="*" element={<PorchApp embedded />} />
      </Route>
      {/* An emailed invitation's answer page (no Promptly chrome) — beats /calendar/*. */}
      <Route
        path="/calendar/answer/:token"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <CalendarAnswerPage />
          </Suspense>
        }
      />
      {/* Promptly Calendar: inside Promptly, except as the installed Calendar app. */}
      <Route path="/calendar" element={<CalendarGate />}>
        <Route index element={<CalendarApp embedded />} />
        <Route path="*" element={<CalendarApp embedded />} />
      </Route>
      {/* Promptly Notes: inside Promptly, except as the installed Notes app. */}
      <Route path="/notes" element={<NotesGate />}>
        <Route index element={<NotesApp embedded />} />
        <Route path="*" element={<NotesApp embedded />} />
      </Route>
      {/* Study: inside Promptly, except as the installed Study app. */}
      <Route path="/study" element={<StudyGate />}>
        <Route index element={<StudyApp />} />
        <Route path="*" element={<StudyApp />} />
      </Route>
      <Route path="/mail" element={<MailGate />}>
        <Route index element={<MailApp />} />
        <Route path="*" element={<MailApp />} />
      </Route>
      {/* Passwords is its own page with a stricter CSP, never part of this bundle. */}
      <Route path="/passwords/*" element={<LeaveForPasswords />} />
      {/* The projects on the person's own computer: ProjectsHost lies over
          everything here, and stays when they go back to Promptly. */}
      <Route path="/projects" element={null} />
      <Route path="/maps" element={<MapsGate />}>
        <Route index element={<MapsApp embedded />} />
        <Route path="*" element={<MapsApp embedded />} />
      </Route>
      {/* The Android app download page (the "Add device" QR lands here). */}
      <Route
        path="/sync"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <SyncLandingPage />
          </Suspense>
        }
      />
      {/* An invite opened by someone who is in already; the setup pages. */}
      <Route
        path="/join"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <JoinPage />
          </Suspense>
        }
      />
      <Route
        path="/welcome"
        element={
          <Suspense fallback={<FullScreenLoading />}>
            <SetupPages />
          </Suspense>
        }
      />
      {voiceHarnessEnabled() && (
        <Route
          path="/dev/voice"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <VoiceHarnessPage />
            </Suspense>
          }
        />
      )}
      {partsPageEnabled() && (
        <Route
          path="/dev/parts"
          element={
            <Suspense fallback={<FullScreenLoading />}>
              <PartsPage />
            </Suspense>
          }
        />
      )}
      <Route element={<AppLayout />}>
        <Route path="/" element={<Navigate to="/chat" replace />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/new" element={<Navigate to="/chat" replace />} />
        {/* Compare mode was decommissioned (Phase 1 cleanup). Any stale
            bookmark to the old /chat/compare* routes falls through to the
            catch-all and redirects to /chat. */}
        <Route path="/chat/:id" element={<ChatPage />} />
        <Route path="/workspaces" element={<WorkspacesPage />} />
        <Route path="/workspaces/:id" element={<WorkspaceDetailPage />} />
        <Route path="/automations" element={<TasksPage />} />
        <Route path="/automations/:id" element={<TaskDetailPage />} />
        {/* Automations used to live at /tasks: old links, bookmarks and
            notifications still land in the right place. */}
        <Route path="/tasks" element={<AutomationsRedirect />} />
        <Route path="/tasks/:id" element={<AutomationsRedirect />} />
        {/* My work folded into Today's Workspaces card. */}
        <Route path="/work" element={<Navigate to="/today" replace />} />
        <Route path="/today" element={<TodayPage />} />
        {/* Only in the Windows app, which lays its own vault over this. */}
        <Route path="/vault" element={<DesktopVaultPage />} />
        {/* Promptly Home: your home's devices (off until an admin turns it on). */}
        <Route path="/home" element={<HomePage />} />
        <Route path="/home/automations/:homeId/:autoId" element={<HomeAutomationPage />} />
        <Route path="/tags" element={<TagsPage />} />
        <Route path="/tags/:tagId" element={<TagPage />} />
        <Route path="/places" element={<PlacesPage />} />
        {/* One person, everywhere: /people/u/<user>, /people/c/<file>/<contact>, /people/p/<photos person>. */}
        <Route path="/people/:kind/:a" element={<PersonHubPage />} />
        <Route path="/people/:kind/:a/:b" element={<PersonHubPage />} />
        {/* Models management lives inside the Settings (admin) tabs
            now. Keep the legacy ``/models`` URL working by redirecting
            straight to the relevant tab so old bookmarks don't 404. */}
        <Route
          path="/models"
          element={
            isAdmin ? (
              <Navigate to="/admin?tab=models" replace />
            ) : (
              <Navigate to="/chat" replace />
            )
          }
        />
        {/* Drive surfaces. Every one has its own deep-linkable URL
            — prereq for the stage-3 "Promptly Drive" PWA split. */}
        {/* The Files shell — rail, drawer, phone tabs (WP-3.5) — wraps
            every browse view; editor pages sit outside it. */}
        <Route element={<FilesShell />}>
          <Route path="/files" element={<FilesPage />} />
          <Route path="/files/home" element={<FilesHomePage />} />
          {/* Photos: one menu across all its pages (PhotosShell). */}
          <Route path="/files/photos" element={<PhotosShell />}>
            {photoPageRoutes()}
          </Route>
          <Route path="/files/devices" element={<FilesDevicesPage />} />
          <Route path="/files/store" element={<Navigate to="/apps/store" replace />} />
          <Route path="/files/import" element={<ImportsPage />} />
          <Route path="/files/import/:importId" element={<ImportJobPage />} />
          <Route path="/files/folder/:folderId" element={<FilesPage />} />
          <Route path="/files/recent" element={<RecentFilesPage />} />
          <Route path="/files/starred" element={<StarredFilesPage />} />
          <Route path="/files/rooms-uploads" element={<RoomsUploadsPage />} />
          <Route path="/files/shared" element={<SharedWithMePage />} />
          <Route path="/files/trash" element={<TrashPage />} />
          <Route path="/files/links" element={<SharedLinksPage />} />
          <Route path="/files/search" element={<SearchResultsPage />} />
          <Route path="/files/workspaces" element={<WorkspaceDrivesIndexPage />} />
          <Route path="/files/workspaces/:wsId" element={<WorkspaceDrivePage />} />
        </Route>
        <Route path="/files/f/:fileId" element={<FileDeepLinkPage />} />
        <Route path="/link/:kind/:id" element={<LinkRedirectPage />} />
        <Route path="/files/doc/:fileId" element={<OfficeEditorPage />} />
        <Route path="/files/sheet/:fileId" element={<OfficeEditorPage />} />
        <Route path="/files/whiteboard/:fileId" element={<OfficeEditorPage />} />
        {/* Forms: the builder (a form is a file) and the Forms home. */}
        <Route path="/files/form/:fileId" element={<FormBuilderPage />} />
        <Route path="/forms" element={<FormsHomePage />} />
        <Route path="/clock/*" element={<ClockApp />} />

        <Route path="/files/item/:fileId" element={<ItemPage />} />
        {/* Apps: the launcher, the store, and each app (its file). Every
            app's data lives in My files › Apps › <App>. */}
        <Route path="/apps" element={<AppsPage />} />
        <Route path="/apps/store" element={<ItemStorePage />} />
        <Route path="/apps/install" element={<InstallAppsPage />} />
        <Route path="/apps/:kind" element={<AppLaunch />} />
        <Route path="/apps/:kind/:fileId" element={<ItemPage />} />
        <Route path="/archive" element={<ArchivePage />} />
        <Route path="/trash" element={<UnifiedTrashPage />} />
        {/* /account opens at the top (Profile); /account/<section> deep-
            links to one section — /account/security used to be the only
            address, whatever it showed (V25). */}
        <Route path="/account" element={<AccountSecurityPage />} />
        <Route path="/account/:section" element={<AccountSecurityPage />} />
        <Route
          path="/admin"
          element={
            canManageOrg ? <AdminPage /> : <Navigate to="/chat" replace />
          }
        />
        <Route path="*" element={<Navigate to="/chat" replace />} />
      </Route>
    </Routes>
  );

  // Under the search box of a new tab in Promptly for Windows: only the day, and no calls.
  if (atStart) {
    return (
      <>
        <Suspense fallback={null}>
          <StartPage />
        </Suspense>
        <ToastViewport />
        <ConfirmHost />
      </>
    );
  }

  return (
    <>
      {authedApp}
      <ProjectsHost />
      {/* Calls: voice prompts and sheets, on every page. */}
      <VoiceRoot />
      {/* Calls: DM calls ringing and the call screen, on every page. */}
      <CallRoot />
      {status === "authenticated" && (
        <Suspense fallback={null}>
          <ClockRinger />
        </Suspense>
      )}
      <UpdateBanner />
      <ToastViewport />
      <ConfirmHost />
      <PromptHost />
    </>
  );
}
