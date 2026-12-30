import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BookingStrip } from "@/features/booking";
import "@/styles/index.css";

// The strip over a page that Promptly books at (`web/booking/window.rs`). There is no engine here:
// it shows where the page is, and has the few buttons that go with it.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BookingStrip />
  </StrictMode>,
);
