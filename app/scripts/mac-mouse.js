// The mouse itself, for `mac-use.sh`: click <x> <y>, or drag <x> <y> <to x> <to y>.
ObjC.import("CoreGraphics");
function run([what, ...at]) {
  const [x, y, tox, toy] = at.map(Number);
  const send = (kind, px, py) => {
    $.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(null, kind, { x: px, y: py }, $.kCGMouseButtonLeft));
    delay(0.05);
  };
  send($.kCGEventMouseMoved, x, y);
  send($.kCGEventLeftMouseDown, x, y);
  delay(0.2);
  if (what === "drag") for (let i = 1; i <= 10; i++) send($.kCGEventLeftMouseDragged, x + ((tox - x) * i) / 10, y + ((toy - y) * i) / 10);
  send($.kCGEventLeftMouseUp, what === "drag" ? tox : x, what === "drag" ? toy : y);
}
