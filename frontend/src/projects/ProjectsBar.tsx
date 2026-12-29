import { LogOut, Moon, Sun } from "lucide-react";
import { useState, type ReactNode } from "react";

import { AppFace, PlainFace } from "@/components/frame/dockParts";
import { MyFace } from "@/components/frame/MeMenu";
import { Menu } from "@/components/shared/Menu";
import { CORE_APPS } from "@/items/builtInApps";
import { logout } from "@/lib/session";
import { useAuthStore } from "@/store/authStore";
import { useThemeStore } from "@/store/themeStore";
import { chooseTheme } from "@/theme/choose";

const PROJECTS = CORE_APPS.find((a) => a.id === "projects");

/**
 * The bar of Projects as a phone app of its own (P Projects): the same as Promptly's, with
 * Projects at the left, the box in the middle and the person at the right. A chat's message box
 * has this place once a project is open.
 */
export function ProjectsBar({ onTop, children }: { onTop: () => void; /** The box. */ children: ReactNode }) {
  const [me, setMe] = useState(false);
  const [face, setFace] = useState<HTMLButtonElement | null>(null);
  const user = useAuthStore((s) => s.user);
  const theme = useThemeStore((s) => s.theme);
  const dark = theme === "dark" || (theme === "system" && document.documentElement.classList.contains("dark"));
  return (
    // The window around it keeps off the phone's own bar already.
    <div role="group" aria-label="Dock" className="dock" style={{ bottom: 12 }}>
      <button type="button" aria-label="Projects" aria-current="page" onClick={onTop} className="dk">
        {PROJECTS && <AppFace app={PROJECTS} size={48} />}
      </button>
      {children}
      <button ref={setFace} type="button" aria-label="You" aria-haspopup="menu" aria-expanded={me} onClick={() => setMe((o) => !o)} className="dk">
        <PlainFace>
          <MyFace size={30} />
        </PlainFace>
      </button>
      <Menu
        open={me}
        onClose={() => setMe(false)}
        anchor={face}
        label="You"
        placement="top-end"
        className="w-56"
        items={[
          { type: "label", label: user?.username ?? "You" },
          { label: dark ? "Light" : "Dark", icon: dark ? Sun : Moon, keepOpen: true, onSelect: () => chooseTheme({ mode: dark ? "light" : "dark" }) },
          { type: "divider" },
          { label: "Log out", icon: LogOut, onSelect: () => void logout() },
        ]}
      />
    </div>
  );
}
