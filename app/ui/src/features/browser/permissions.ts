/** What a site can ask for, in the words of someone who is asked. The shell knows them by `id`. */
export const ASKED: { id: string; label: string; short: string; hint: string }[] = [
  { id: "location", label: "Your location", short: "Location", hint: "Where this computer is." },
  { id: "notifications", label: "Notifications", short: "Notifications", hint: "Messages in the corner of your screen. Promptly's own are not affected." },
  { id: "camera", label: "Camera", short: "Camera", hint: "For video calls, or a photo for a form." },
  { id: "microphone", label: "Microphone", short: "Microphone", hint: "For calls and dictation." },
  { id: "clipboard", label: "What you copied", short: "Clipboard", hint: "Reading the clipboard by itself. Pasting yourself always works." },
  { id: "downloads", label: "Several downloads at once", short: "Several downloads", hint: "More files after the first, without another click." },
  { id: "files", label: "Changing files on this computer", short: "Files", hint: "For editors that save straight into a file or folder you choose." },
  { id: "sensors", label: "Motion and light sensors", short: "Sensors", hint: "Mostly for tablets." },
  { id: "midi", label: "Music devices (MIDI)", short: "Music devices", hint: "Keyboards and other instruments." },
  { id: "fonts", label: "Your fonts", short: "Fonts", hint: "The fonts installed on this computer." },
  { id: "screens", label: "Your screens", short: "Screens", hint: "Placing windows on more than one screen." },
];
