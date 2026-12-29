import { Suspense, useRef, useState } from "react";
import { Archive, Eraser, Heart, Home, Search, Settings2, Upload } from "lucide-react";
import { Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { PhotoSettingsDialog } from "@/components/photos/PhotoSettingsDialog";
import { PhotosAppTabs } from "@/components/photos/PhotosAppTabs";
import { PhotosDropZone } from "@/components/photos/photosDrop";
import { usePhotosHeadStore } from "@/components/photos/photosHead";
import { usePhotosBase, usePhotosPath } from "@/components/photos/photosPath";
import { RouteBoundary } from "@/components/system/RouteBoundary";
import { IconButton } from "@/components/shared/IconButton";
import { useInFrame } from "@/components/frame/dockState";
import { PageHeader } from "@/components/shared/PageHeader";
import { VoicePill } from "@/rtc/ui/VoicePill";
import { useIsMobile } from "@/hooks/useIsMobile";
import { UnderstandingStatus } from "@/components/photos/UnderstandingStatus";
import { useUploadStore } from "@/store/uploadStore";
import { toast } from "@/store/toastStore";
import { SkeletonTileGrid } from "@/components/shared/Skeleton";
import { useAskedSettings } from "@/settings/asked";

/** Photos' own top, on its main parts (the timeline, albums, faces, places,
 *  clean-up, search): it stays put while you move between them. One album,
 *  person or place has a top of its own, with a way back. */

type Part = "all" | "albums" | "people" | "places";

// Sub-paths under the Photos base (``/files/photos`` or ``/photos``).
const MAIN: { value: Part; label: string; sub: string }[] = [
  { value: "all", label: "Photos", sub: "" },
  { value: "albums", label: "Albums", sub: "/albums" },
  { value: "people", label: "Faces", sub: "/people" },
  // The map lives under Places (its List / Map switch).
  { value: "places", label: "Places", sub: "/places" },
];

const MORE = [
  { key: "favorites", label: "Favourites", icon: Heart, sub: "?view=favorites" },
  { key: "archive", label: "Archive", icon: Archive, sub: "?view=archive" },
  { key: "family", label: "Family", icon: Home, sub: "?view=family" },
  { key: "cleanup", label: "Clean up", icon: Eraser, sub: "/cleanup" },
] as const;

/** ``app``: inside the standalone Promptly Photos app, where a phone has the
 *  parts at the bottom (PhotosAppTabs). */
export function PhotosShell({ app = false }: { app?: boolean } = {}) {
  const { pathname } = useLocation();
  const base = usePhotosBase();
  const photosPath = usePhotosPath();
  const isPhone = useIsMobile();
  const framed = useInFrame();
  const phoneApp = app && isPhone;
  const [params] = useSearchParams();
  const [settingsOpen, setSettingsOpen] = useState(false);
  useAskedSettings(() => setSettingsOpen(true));
  // Uploads go into the Photos folder, by the month each was taken.
  const uploadInput = useRef<HTMLInputElement>(null);
  const startUploads = useUploadStore((s) => s.startUploads);
  const navigate = useNavigate();
  const head = usePhotosHeadStore((s) => s.head);

  // Which part you are in; null on a page with its own top.
  const sub = pathname.slice(base.length).replace(/\/+$/, "");
  const here = params.has("addTo")
    ? null
    : sub === ""
      ? params.get("view") || "all"
      : ({ "/albums": "albums", "/people": "people", "/places": "places", "/map": "places", "/cleanup": "cleanup", "/search": "search" } as Record<string, string>)[sub] ?? null;
  const inMore = MORE.find((m) => m.key === here);
  const upload = (files: File[]) => {
    if (files.length) startUploads({ files, scope: "mine", folderId: null, route: "camera" });
  };
  const pickFiles = () => uploadInput.current?.click();
  const uploadAction = { label: "Upload", icon: Upload, onClick: pickFiles };
  const action = head.action === null ? undefined : head.action ?? (here === "all" ? uploadAction : undefined);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <input
        ref={uploadInput}
        type="file"
        multiple
        accept="image/*,video/*,.heic,.heif,.dng,.mov"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          upload(files);
        }}
      />
      {isPhone && !framed && <VoicePill />}
      {here && (
        <PageHeader<Part | "">
          title={inMore?.label ?? (here === "search" ? "Search" : "Photos")}
          onBack={inMore || here === "search" ? () => navigate(photosPath()) : undefined}
          backLabel="Back to Photos"
          sections={phoneApp || inMore || here === "search" ? undefined : MAIN}
          section={here as Part}
          onSection={(v) => navigate(photosPath(MAIN.find((m) => m.value === v)?.sub))}
          end={
            <>
              <UnderstandingStatus />
              {here !== "search" && !phoneApp && <IconButton label="Search photos" icon={Search} onClick={() => navigate(photosPath("/search"))} />}
            </>
          }
          more={[
            ...(head.more ?? []),
            !!head.more?.length && { type: "divider" as const },
            ...MORE.map((m) => m.key !== here && { label: m.label, icon: m.icon, onSelect: () => navigate(photosPath(m.sub)) }),
            { type: "divider" },
            (here !== "all" || head.action !== undefined) && { label: "Upload", icon: Upload, onSelect: pickFiles },
            { label: "Settings", icon: Settings2, onSelect: () => setSettingsOpen(true) },
          ]}
          // In the app on a phone the parts are at the bottom, where it would float.
          action={here === "search" || !action ? undefined : { ...action, stays: phoneApp }}
        />
      )}
      {/* Drop photos anywhere below the menu to upload them. */}
      <PhotosDropZone
        className="relative flex min-h-0 flex-1 flex-col"
        onFiles={upload}
        onNothing={() => toast.info("Only photos and videos can go in Photos.")}
      >
        {/* In Files, AppLayout's boundary catches a page's chunk loading;
            the standalone app has none above it, so it brings its own. */}
        {app ? (
          <RouteBoundary>
            <Suspense
              fallback={
                <SkeletonTileGrid count={24} className="p-4" label="Loading" />
              }
            >
              <Outlet />
            </Suspense>
          </RouteBoundary>
        ) : (
          <Outlet />
        )}
      </PhotosDropZone>
      {phoneApp && <PhotosAppTabs onSettings={() => setSettingsOpen(true)} />}
      {settingsOpen && <PhotoSettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
