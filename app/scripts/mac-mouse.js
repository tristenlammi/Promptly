// The mouse itself, for `mac-use.sh` and `mac-browse.mjs`: click <x> <y>, cmd-click, right or
// move with the same, or drag <x> <y> <to x> <to y>.
ObjC.import("CoreGraphics");
function run([what, ...at]) {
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
