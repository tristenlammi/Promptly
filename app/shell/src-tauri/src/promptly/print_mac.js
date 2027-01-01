// A Mac's web view does nothing when a page asks to be printed. So the page goes to an address
// that is none, which the app takes for the wish it is (`navigating`) and opens the system's window
// for it. That prints the whole page: what a page made in a frame to be printed, a PDF's pages for
// one, is put into the page itself for it, seen on paper alone.
(function () {
  if (window !== window.top) return;
  var put = [];
  var clear = function () {
    put.splice(0).forEach(function (e) { e.remove(); });
  };
  var print = function () { location.href = "promptly-print:"; };
  window.print = function () {
    clear();
    print();
  };
  var was = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
  Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
    configurable: true,
    enumerable: true,
    get: function () {
      var win = was.get.call(this);
      try {
        // Another site's frame refuses this, and keeps its own.
        if (win && win.document) win.print = function () { frame(win.document); };
      } catch (e) {}
      return win;
    },
  });
  function frame(from) {
    clear();
    var box = document.createElement("div");
    box.id = "pp-on-paper";
    Array.prototype.forEach.call(from.body.childNodes, function (n) { box.appendChild(document.importNode(n, true)); });
    var style = document.createElement("style");
    style.textContent =
      "@media screen { #pp-on-paper { display: none } }\n@media print {\n" +
      Array.prototype.map.call(from.querySelectorAll("style"), function (s) { return s.textContent; }).join("\n") +
      "\nbody > :not(#pp-on-paper) { display: none !important }\n" +
      "html, body { height: auto !important; overflow: visible !important; position: static !important }\n}";
    document.head.appendChild(style);
    document.body.appendChild(box);
    put = [style, box];
    // The same pictures again, which are there already; the system looks only once they are drawn.
    Promise.all(Array.prototype.map.call(box.querySelectorAll("img"), function (i) { return i.decode().catch(function () {}); })).then(print);
  }
})();
