import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PrivateWindow } from "@/features/browser/private";
import "@/styles/index.css";

// The page of a private window (`web/private.rs`). There is no engine here, and so no chats, no
// projects and no settings: only the browser. What goes wrong is not reported either.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PrivateWindow />
  </StrictMode>,
);
