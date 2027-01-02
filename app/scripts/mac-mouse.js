// The mouse itself, for `mac-use.sh` and `mac-browse.mjs`: click <x> <y>, cmd-click, right or
// move with the same, or drag <x> <y> <to x> <to y>. `allow` says yes where the system itself asks
// something in the middle of the screen, and tells what it was.
ObjC.import("CoreGraphics");
ObjC.import("Foundation");
function asked() {
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))) ?? [];
  const its = all.find((w) => /UserNotificationCenter|CoreServicesUIAgent|SecurityAgent/.test(w.kCGWindowOwnerName) && w.kCGWindowBounds.Width > 200 && w.kCGWindowBounds.Width < 500);
  return its && { who: its.kCGWindowOwnerName, ...its.kCGWindowBounds };
}
function run([what, ...at]) {
  if (what === "allow") {
    const box = asked();
    if (!box) return "";
    run(["click", box.X + box.Width * 0.724, box.Y + box.Height * 0.872]);
    delay(0.4);
    return JSON.stringify(box);
  }
  if (what === "windows") return JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))).map((w) => [w.kCGWindowOwnerName, w.kCGWindowLayer, w.kCGWindowBounds.Width, w.kCGWindowBounds.Height]));
  const [x, y, tox, toy] = at.map(Number);
  const right = what === "right";
  const send = (kind, px, py) => {
    const e = $.CGEventCreateMouseEvent(null, kind, { x: px, y: py }, right ? $.kCGMouseButtonRight : $.kCGMouseButtonLeft);
    if (what === "cmd-click") $.CGEventSetFlags(e, $.kCGEventFlagMaskCommand);
    $.CGEventPost($.kCGHIDEventTap, e);
    delay(0.05);
  };
  send($.kCGEventMouseMoved, x, y);
  if (what === "move") return send($.kCGEventMouseMoved, x + 2, y + 2);
  send(right ? $.kCGEventRightMouseDown : $.kCGEventLeftMouseDown, x, y);
  delay(0.2);
  if (what === "drag") for (let i = 1; i <= 10; i++) send($.kCGEventLeftMouseDragged, x + ((tox - x) * i) / 10, y + ((toy - y) * i) / 10);
  send(right ? $.kCGEventRightMouseUp : $.kCGEventLeftMouseUp, what === "drag" ? tox : x, what === "drag" ? toy : y);
}
